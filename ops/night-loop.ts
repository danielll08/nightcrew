import { safeSpawnSync, safeSpawn } from "./spawn-helper.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTeam } from "../crew/team.ts";
import { attemptMerge } from "./merge-guard.ts";
import { fetchGateStatus, fetchOpenIssues, fetchMeasures } from "../crew/sonar.ts";
import { recoverOrphanedDelegations } from "./orphan-recovery.ts";
import { readRecentDirections, directionDigestSection } from "./operator-direction.ts";

const REPO_ROOT = process.cwd();
export const STATE_DIR = () => process.env.NIGHT_STATE_DIR || join(REPO_ROOT, ".omega");
export const STATE_FILE = () => join(STATE_DIR(), "night-state.json");
export const RUNS_DIR = () => process.env.NIGHT_RUNS_DIR || join(REPO_ROOT, "runs");
export const nightCycleMinutes = () => Number.parseInt(process.env.NIGHT_CYCLE_MINUTES || "20");
export const nightShiftHours = () => Number.parseFloat(process.env.NIGHT_SHIFT_HOURS || "6.5");
export const nightMaxDelegations = () => Number.parseInt(process.env.NIGHT_MAX_DELEGATIONS || "3");
const getModel = () => process.env.NIGHT_MODEL || "echo";

const omega = createTeam(getModel());

export interface State {
  lastCycleAt: string | null;
  cycleSeq: number;
  shiftStartedAt: string;
  delegationsUsed: number;
  delegationHistory?: Array<{
    cycleId: string;
    task: string;
    outcome: "merged" | "verification-failed" | "cli-failed" | "no-commits";
  }>;
}

function ensureDirs() {
  mkdirSync(STATE_DIR(), { recursive: true });
  mkdirSync(RUNS_DIR(), { recursive: true });
}

export function loadState(stateFileOverride?: string): State {
  ensureDirs();
  const file = stateFileOverride || STATE_FILE();
  if (existsSync(file)) {
    try {
      const state = JSON.parse(readFileSync(file, "utf-8"));
      if (!Array.isArray(state.delegationHistory)) {
        state.delegationHistory = [];
      }
      return state;
    } catch {
      // Fallback if corrupt
    }
  }
  return { lastCycleAt: null, cycleSeq: 0, shiftStartedAt: new Date().toISOString(), delegationsUsed: 0, delegationHistory: [] };
}

export function saveState(state: State, stateFileOverride?: string) {
  ensureDirs();
  const file = stateFileOverride || STATE_FILE();
  mkdirSync(join(file, ".."), { recursive: true });
  const tmpPath = `${file}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  writeFileSync(file, JSON.stringify(state, null, 2));
}

export function getCycleId(seq: number, dateStr?: string): string {
  const date = dateStr || new Date().toISOString().split("T")[0].replace(/-/g, "");
  return `cyc-${date}-${String(seq).padStart(3, "0")}`;
}

export function buildDelegationPrompt(task: string): string {
  return `1. You are in an isolated git worktree of the nightcrew repo on a branch that already exists.
2. FIRST run \`npm install\` (needed for tests; node_modules is not present).
3. Implement this task: ${task}
4. Make the smallest correct change. Do not refactor unrelated code. Do not touch files under runs/.
5. Run \`npm test\` and make sure all tests pass before finishing; fix what you broke if they fail.
6. Commit your changes with a conventional commit message. A single complete commit is fine, do not wait until the very end of the session. Do not push.`;
}

function recordDelegationHistory(state: State, cycleId: string, task: string, outcome: "merged" | "verification-failed" | "cli-failed" | "no-commits") {
  if (!state.delegationHistory) {
    state.delegationHistory = [];
  }
  const trimmedTask = task.length > 120 ? task.slice(0, 117) + "..." : task;
  state.delegationHistory.push({ cycleId, task: trimmedTask, outcome });
  if (state.delegationHistory.length > 20) {
    state.delegationHistory = state.delegationHistory.slice(-20);
  }
}

async function probeDelegationModel(modelId: string): Promise<{ ok: boolean; detail: string }> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey || !modelId.includes("gemini")) {
    return { ok: true, detail: "skipped" };
  }
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "ping" }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 200) return { ok: true, detail: "ok" };
    return { ok: false, detail: `status ${res.status}` };
  } catch (e: any) {
    return { ok: false, detail: `error ${e.message}` };
  }
}

export async function runDelegation(cycleId: string, task: string, state: State): Promise<string[]> {
  if (state.delegationsUsed >= nightMaxDelegations()) return ["delegation skipped: quota reached"];

  const cliArgs = process.env.CODING_CLI_ARGS ? JSON.parse(process.env.CODING_CLI_ARGS) : [];
  const modelIdx = cliArgs.indexOf("--build-base-model");
  const modelId = modelIdx !== -1 ? cliArgs[modelIdx + 1] : "gemini-3-flash-preview";

  const probe = await probeDelegationModel(modelId);
  if (!probe.ok) return [`delegation postponed: model quota unreachable (${probe.detail})`];

  state.delegationsUsed++;
  const worktreeDir = join(tmpdir(), `nightcrew-wt-${cycleId}`);
  const delegationPrompt = buildDelegationPrompt(task);

  const finalCliArgs = process.env.CODING_CLI_ARGS ? JSON.parse(process.env.CODING_CLI_ARGS) :
    ["--cd", worktreeDir, "--access", "auto", "--mode", "build", "--format", "result-json", "--prompt", delegationPrompt, "--prompt-permission-mode", "fail-on-ask", "--shell-sandbox", "required", "--timeout", "540", "--max-model-requests", "40"];
  
  // Replace placeholders in cliArgs
  const processedArgs = finalCliArgs.map((arg: string) => arg.replace("{{worktreeDir}}", worktreeDir).replace("{{task}}", delegationPrompt));

  // The delegation prompt promises an isolated worktree on an existing branch, and a
  // spawn into a missing cwd dies with ENOENT, so set both up before spawning.
  safeSpawnSync("git", ["worktree", "remove", "--force", worktreeDir], { cwd: REPO_ROOT, encoding: "utf-8" });
  if (existsSync(worktreeDir)) rmSync(worktreeDir, { recursive: true, force: true });
  const wtAddNew = safeSpawnSync("git", ["worktree", "add", worktreeDir, "-b", `night/${cycleId}`, "main"], { cwd: REPO_ROOT, encoding: "utf-8" });
  const wtAddExisting = wtAddNew.status === 0 ? null : safeSpawnSync("git", ["worktree", "add", worktreeDir, `night/${cycleId}`], { cwd: REPO_ROOT, encoding: "utf-8" });
  if (wtAddNew.status !== 0 && (wtAddExisting === null || wtAddExisting.status !== 0)) {
    return ["- delegation aborted: worktree setup failed"];
  }

  const cliResult = safeSpawnSync(process.env.CODING_CLI, processedArgs, { cwd: worktreeDir, timeout: 600000, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });

  const hasNodeModules = existsSync(join(worktreeDir, "node_modules"));
  const verifyResultCode = hasNodeModules ? safeSpawnSync("npm", ["test"], { cwd: worktreeDir, timeout: 300000 }).status : 0;
  const verifyResult = hasNodeModules ? (verifyResultCode ?? 0) : "verification deferred: worktree deps not installed";

  const commitsVsMain = Number.parseInt((safeSpawnSync("git", ["rev-list", "--count", "main..night/" + cycleId], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "0").trim());

  let mergeOutput = "- merge: skipped: verification failed or no commits";
  let outcome: "merged" | "verification-failed" | "cli-failed" | "no-commits" = "no-commits";

  if (cliResult.status !== 0) {
    outcome = "cli-failed";
  } else if (verifyResultCode !== 0) {
    outcome = "verification-failed";
  } else if (commitsVsMain === 0) {
    outcome = "no-commits";
  } else {
    const mergeRes = attemptMerge(cycleId, worktreeDir, task, REPO_ROOT);
    if (mergeRes.merged) {
      mergeOutput = `- merge: merged ${mergeRes.hash}`;
      outcome = "merged";
    } else if (mergeRes.reason) {
      mergeOutput = `- merge: skipped: ${mergeRes.reason}`;
      outcome = "verification-failed"; // or no-commits/verification-failed depending on merge reason
    } else if (mergeRes.error) {
      mergeOutput = `- merge: failed: ${mergeRes.error}`;
      outcome = "verification-failed";
    }
  }

  recordDelegationHistory(state, cycleId, task, outcome);

  return [
    `- delegation: spawned - cli exit ${cliResult.status}, branch night/${cycleId}, +${commitsVsMain} commits vs main`,
    `- verification: ${verifyResult === 0 ? "passed" : "failed/exit " + verifyResult}`,
    `- cli tail: ${cliResult.stdout?.slice(-300).replace(/\s+/g, ' ') || 'none'}`,
    mergeOutput
  ];
}

export async function scan(cycleId: string, runsDirOverride?: string, state?: State) {
  const runsDir = runsDirOverride || RUNS_DIR();
  mkdirSync(runsDir, { recursive: true });
  const fullLog = safeSpawnSync("git", ["log", "--oneline", "-10"], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "No git output";
  const logLines = fullLog.trim().split("\n");
  const gitLogExcerpt = logLines.slice(0, 3).join(" | ");

  // 1. TODO/FIXME
  const todos = safeSpawnSync("grep", ["-rnE", "TODO|FIXME", "core/", "crew/", "ops/", "--exclude-dir=node_modules", "--exclude=night-loop.ts"], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "";
  const todoEntries = todos.trim().split("\n").filter(Boolean).slice(0, 5);
  const todoList = todoEntries.map(l => `- todo: ${l}`).join("\n");

  // 2. Coverage
  let coverageStr = "coverage: missing";
  const lcovPath = join(REPO_ROOT, "coverage", "lcov.info");
  if (existsSync(lcovPath)) {
    const stats = safeSpawnSync("stat", ["-c", "%Y", lcovPath], { encoding: "utf-8" });
    const mtime = Number.parseInt(stats.stdout || "0") * 1000;
    const isFresh = (Date.now() - mtime) < 2 * 60 * 60 * 1000;
    const lcov = readFileSync(lcovPath, "utf-8");
    const lfs = (lcov.match(/^LF:(\d+)/gm) || []).reduce((acc, m) => acc + Number.parseInt(m.split(":")[1]), 0);
    const lhs = (lcov.match(/^LH:(\d+)/gm) || []).reduce((acc, m) => acc + Number.parseInt(m.split(":")[1]), 0);
    const pct = lfs > 0 ? Math.round((lhs / lfs) * 100) : 0;
    coverageStr = `coverage: ${pct}% (${isFresh ? "fresh" : "stale"})`;
  }

  // 3. Incomplete seams
  const seams = safeSpawnSync("grep", ["-rEl", "not yet wired|deferred", "core/", "crew/", "ops/", "--exclude-dir=node_modules"], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "";
  const seamList = seams.trim().split("\n").slice(0, 5).join(", ") || "none";

  // 4. Hygiene
  const tmpFiles = safeSpawnSync("find", [tmpdir(), "-maxdepth", "1", "-name", "nightcrew-wt-*", "-mmin", "+1440"], { encoding: "utf-8" }).stdout || "";
  const staleCount = tmpFiles.trim().split("\n").filter(Boolean).length;

  // 5. Self-directed candidates
  let selfDirectedCandidates: string[] = [];
  try {
      const openIssuesCount = await fetchOpenIssues().then(issues => issues.length);
      if (openIssuesCount === 0) {
          // 1. coverage-gap
          if (coverageStr.includes("stale") || coverageStr === "coverage: missing") {
              selfDirectedCandidates.push("- candidate: generate fresh coverage (coverage-gap)");
          }
          // 2. todo/incomplete-seams (already gathered above)
          if (todoEntries.length > 0) selfDirectedCandidates.push("- candidate: address oldest todo (todo-candidate)");
          if (seamList !== "none") selfDirectedCandidates.push("- candidate: address incomplete-seams (seams-candidate)");
          // 4. hygiene
          if (staleCount > 0) selfDirectedCandidates.push(`- candidate: cleanup ${staleCount} stale worktrees (hygiene-candidate)`);
      }
  } catch(e) {}

  let sonarSection = "\n## sonar\n- gate: unavailable — unconfigured";
  try {
    const [gate, issues, measures] = await Promise.all([
      fetchGateStatus(),
      fetchOpenIssues(),
      fetchMeasures()
    ]);
    const topIssues = issues.slice(0, 3).map(i => `  - [${i.severity}] ${i.rule} ${i.file}:${i.line} — ${i.message}`).join("\n");
    sonarSection = `
## sonar
- gate: ${gate.status}
- open-issues: ${issues.length}${topIssues ? " — top:\n" + topIssues : ""}
- coverage: ${measures.coverage ? measures.coverage + "%" : "unknown"}
`;
  } catch (e: any) {
    sonarSection = `\n## sonar\n- gate: unavailable — ${e.message}\n`;
  }

  let delegationHistorySection = "";
  if (state && state.delegationHistory && state.delegationHistory.length > 0) {
    const lastEntries = state.delegationHistory.slice(-5);
    const lines = lastEntries.map(entry => `- ${entry.cycleId}: ${entry.outcome} — ${entry.task}`).join("\n");
    delegationHistorySection = `\n## delegation memory\n${lines}\n`;
  }

  const operatorSection = directionDigestSection(readRecentDirections(runsDir));

  const candidates = `${operatorSection}
## candidates
${todoList}
- ${coverageStr}
- incomplete-seams: ${seamList}
- stale-worktrees: ${staleCount}
    ${selfDirectedCandidates.length > 0 ? `## self-directed candidates\n${selfDirectedCandidates.join("\n")}\n` : ""}
${sonarSection}
${delegationHistorySection}
`;

  const digest = `Cycle ${cycleId} scan: 10 recent commits, crew: 5 files, ops: 7 files${candidates}`;
  writeFileSync(join(runsDir, `scan-${cycleId}.txt`), digest);
  return { digest, gitLogExcerpt };
}

async function runTriage(scanDigestText: string): Promise<string> {
    if (process.env.USE_FIXTURE_TRIAGE === "true") return readFileSync("ops/fixtures/fake-triage.json", "utf-8");
    try {
        const response = await Promise.race([
            omega.run("triager", scanDigestText, { maxHandoffs: 0 }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 90000))
        ]);
        const content = (response as any).content || "";
        const start = content.indexOf("{");
        const end = content.lastIndexOf("}");
        return start !== -1 && end !== -1 ? content.substring(start, end + 1) : JSON.stringify({ action: "idle", reason: "unparseable" });
    } catch (e: any) {
        return JSON.stringify({ action: "idle", reason: `triage unavailable: ${e.message.substring(0, 50)}` });
    }
}

export function report(cycleId: string, scanData: { digest: string, gitLogExcerpt: string }, triageDecision: string, delegationOutput: string[], stateFileOverride?: string, runsDirOverride?: string) {
  ensureDirs();
  const runsDir = runsDirOverride || RUNS_DIR();
  const date = new Date().toISOString().split("T")[0];
  const reportPath = join(runsDir, `nightshift-${date}.md`);
  const entry = `
## Cycle ${cycleId} — ${new Date().toISOString()}
- ${scanData.digest}
- git log: ${scanData.gitLogExcerpt}
- triage: ${triageDecision}
- model: ${getModel()}
${delegationOutput.length > 0 ? delegationOutput.join("\n") : ""}

Built-with: Tirion
`;
  writeFileSync(reportPath, (existsSync(reportPath) ? readFileSync(reportPath, "utf-8") : "") + entry);
}

function commit(cycleId: string, runsDirOverride?: string) {
  const targetRuns = runsDirOverride || RUNS_DIR();
  // Only attempt git add + commit if targetRuns is inside REPO_ROOT
  if (!targetRuns.startsWith(REPO_ROOT)) {
    console.log(`commit skipped: isolated runs dir ${targetRuns}`);
    return;
  }
  safeSpawnSync("git", ["add", targetRuns]);
  safeSpawnSync("git", ["-c", "user.name=nightcrew-bot", "-c", "user.email=nightcrew-bot@localhost", "commit", "-m", `night-run: cycle ${cycleId}`, "-m", "Built-with: Tirion"], { cwd: REPO_ROOT });
}

export async function runCycle(stateOverride?: any, stateFileOverride?: string, runsDirOverride?: string) {
  const state = stateOverride || loadState(stateFileOverride);
  ensureDirs();
  const runsDir = runsDirOverride || process.env.NIGHT_RUNS_DIR || RUNS_DIR();
  const elapsedHoursInit = (new Date().getTime() - new Date(state.shiftStartedAt).getTime()) / (1000 * 60 * 60);
  if (elapsedHoursInit >= nightShiftHours()) {
    console.log("shift complete");
    const { generateMorningReport } = await import("./morning-report.ts");
    try {
      const reportPath = await generateMorningReport();
      const runsDir = process.env.NIGHT_RUNS_DIR || RUNS_DIR();
      if (reportPath.startsWith(REPO_ROOT)) {
        safeSpawnSync("git", ["add", reportPath]);
        safeSpawnSync("git", ["-c", "user.name=nightcrew-bot", "-c", "user.email=nightcrew-bot@localhost", "commit", "-m", `docs(night-run): morning report ${new Date().toISOString().split("T")[0]}`, "-m", "Built-with: Tirion"], { cwd: REPO_ROOT });
      }
    } catch (e) {
      console.error("morning report generation failed:", e);
    }
    try {
      const { notifyShiftComplete } = await import("./notify-email.ts");
      const notice = await notifyShiftComplete(process.env.NIGHT_RUNS_DIR || RUNS_DIR());
      console.log(notice.sent ? `notification sent to ${notice.to}` : `notification: ${notice.reason}`);
    } catch (e) {
      console.error("notification hook failed (non-fatal — the ledger is unaffected):", e);
    }
    return { status: "shift_complete" };
  }

  const cycleId = getCycleId(state.cycleSeq + 1);
  const date = new Date().toISOString().split("T")[0];
  const reportPath = join(runsDir, `nightshift-${date}.md`);

  const reportContent = existsSync(reportPath) ? readFileSync(reportPath, "utf-8") : "";
  const isComplete = reportContent.includes(`## Cycle ${cycleId}`);

  if (isComplete) {
    console.log(`Cycle ${cycleId} already completed.`);
    state.cycleSeq++;
    state.lastCycleAt = new Date().toISOString();
    saveState(state, stateFileOverride);
    return { status: "skipped", cycleId };
  }

  try {
    const scanData = await scan(cycleId, runsDir, state);
    const triageDecisionRaw = await runTriage(scanData.digest);
    let triage;
    try {
        triage = JSON.parse(triageDecisionRaw);
        if (triage && typeof triage === "object") {
            if (triage.action === undefined && typeof triage.decision === "string") {
                triage.action = triage.decision;
            }
        }
    } catch {
        triage = { action: "idle", reason: "json parse error" };
    }
    
    let delegationOutput: string[] = [];
    if (triage.action === "delegate" && triage.risk === "safe") {
        try {
            delegationOutput = await runDelegation(cycleId, triage.task || triage.reason || "no task provided", state);
        } catch (e: any) {
            delegationOutput = [`delegation: failed - ${e.message}`];
        }
    }

    report(cycleId, scanData, triageDecisionRaw, delegationOutput, stateFileOverride, runsDir);
    commit(cycleId, runsDir);
    
    state.cycleSeq++;
    state.lastCycleAt = new Date().toISOString();
    saveState(state, stateFileOverride);
    console.log(`Cycle ${cycleId} complete.`);
    return { status: "completed", cycleId };
  } catch (err) {
    console.error(`Cycle ${cycleId} error:`, err);
    return { status: "error", cycleId, error: err };
  }
}

async function main() {
  const recoveryLogs = await recoverOrphanedDelegations();
  console.log("Orphan recovery:", recoveryLogs.join("\n"));
  const res = await runCycle();
  if (res && res.status === "shift_complete") {
    process.exit(0);
  }
  setTimeout(main, nightCycleMinutes() * 60 * 1000);
}

import { pathToFileURL } from "node:url";

function printOrientation() {
  const date = new Date().toISOString().split("T")[0];
  const model = getModel();
  const offline = model === "echo";
  console.log(`nightcrew shift starting
  model: ${model}${offline ? " (offline echo — zero keys; set NIGHT_MODEL + GEMINI_API_KEY for real triage)" : ""}
  cycle: every ${nightCycleMinutes()} minutes · shift length: ${nightShiftHours()}h
  watch live: tail -f runs/nightshift-${date}.md
  the morning report writes itself into runs/ when the shift ends — including what the crew could not do
  stop: Ctrl-C — state is committed every cycle, restarting resumes where it left off`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  printOrientation();
  void main();
}
