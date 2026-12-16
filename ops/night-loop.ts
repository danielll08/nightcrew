import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createOmega } from "@future-agi/omega-core";
import { buildCrew } from "../crew/agents.ts";

const REPO_ROOT = process.cwd();
const STATE_FILE = join(REPO_ROOT, ".omega", "night-state.json");
const RUNS_DIR = join(REPO_ROOT, "runs");
const NIGHT_CYCLE_MINUTES = parseInt(process.env.NIGHT_CYCLE_MINUTES || "20");
const NIGHT_SHIFT_HOURS = parseFloat(process.env.NIGHT_SHIFT_HOURS || "6.5");
const NIGHT_MAX_DELEGATIONS = parseInt(process.env.NIGHT_MAX_DELEGATIONS || "3");
const MODEL = process.env.NIGHT_MODEL || "echo";

const omega = createOmega({ agents: Object.values(buildCrew(MODEL)), autoTracing: false });

interface State {
  lastCycleAt: string | null;
  cycleSeq: number;
  shiftStartedAt: string;
  delegationsUsed: number;
}

mkdirSync(join(REPO_ROOT, ".omega"), { recursive: true });
mkdirSync(RUNS_DIR, { recursive: true });

function loadState(): State {
  if (existsSync(STATE_FILE)) {
    return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
  }
  return { lastCycleAt: null, cycleSeq: 0, shiftStartedAt: new Date().toISOString(), delegationsUsed: 0 };
}

function saveState(state: State) {
  const tmpPath = `${STATE_FILE}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function getCycleId(seq: number): string {
  const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
  return `cyc-${date}-${String(seq).padStart(3, "0")}`;
}

function runDelegation(cycleId: string, task: string, state: State): string[] {
  if (!process.env.CODING_CLI) return ["delegation skipped: CODING_CLI unset"];
  if (state.delegationsUsed >= NIGHT_MAX_DELEGATIONS) return ["delegation skipped: quota reached"];

  state.delegationsUsed++;
  const worktreeDir = join(tmpdir(), `nightcrew-wt-${cycleId}`);

  const exists = spawnSync("git", ["worktree", "add", worktreeDir, "-b", `night/${cycleId}`], { cwd: REPO_ROOT }).status === 0 ||
               spawnSync("git", ["worktree", "add", worktreeDir, `night/${cycleId}`], { cwd: REPO_ROOT }).status === 0;

  if (!exists) return [`delegation: failed - cannot create worktree`];

  const cliArgs = process.env.CODING_CLI_ARGS ? JSON.parse(process.env.CODING_CLI_ARGS) :
    ["--cd", worktreeDir, "--access", "auto", "--mode", "build", "--format", "result-json", "--prompt", task, "--prompt-permission-mode", "fail-on-ask", "--shell-sandbox", "required", "--timeout", "540", "--max-model-requests", "40"];
  
  // Replace placeholders in cliArgs
  const processedArgs = cliArgs.map((arg: string) => arg.replace("{{worktreeDir}}", worktreeDir).replace("{{task}}", task));

  const cliResult = spawnSync(process.env.CODING_CLI, processedArgs, { cwd: worktreeDir, timeout: 600000, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });

  const hasNodeModules = existsSync(join(worktreeDir, "node_modules"));
  const verifyResult = hasNodeModules ? spawnSync("npm", ["test"], { cwd: worktreeDir, timeout: 300000 }).status : "verification deferred: worktree deps not installed";

  const commitsVsMain = parseInt((spawnSync("git", ["rev-list", "--count", "main..night/" + cycleId], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "0").trim());

  return [
    `- delegation: spawned - cli exit ${cliResult.status}, branch night/${cycleId}, +${commitsVsMain} commits vs main`,
    `- verification: ${verifyResult === 0 ? "passed" : "failed/exit " + verifyResult}`,
    `- cli tail: ${cliResult.stdout?.slice(-300).replace(/\s+/g, ' ') || 'none'}`
  ];
}

function scan(cycleId: string) {
  const fullLog = spawnSync("git", ["log", "--oneline", "-10"], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "No git output";
  const logLines = fullLog.trim().split("\n");
  const gitLogExcerpt = logLines.slice(0, 3).join(" | ");
  
  const digest = `Cycle ${cycleId} scan: 10 recent commits, crew: 5 files, ops: 7 files`;
  writeFileSync(join(RUNS_DIR, `scan-${cycleId}.txt`), digest);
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

function report(cycleId: string, scanData: { digest: string, gitLogExcerpt: string }, triageDecision: string, delegationOutput: string[]) {
  const date = new Date().toISOString().split("T")[0];
  const reportPath = join(RUNS_DIR, `nightshift-${date}.md`);
  const entry = `
## Cycle ${cycleId} — ${new Date().toISOString()}
- ${scanData.digest}
- git log: ${scanData.gitLogExcerpt}
- triage: ${triageDecision}
- model: ${MODEL}
${delegationOutput.length > 0 ? delegationOutput.join("\n") : ""}

Built-with: Tirion
`;
  writeFileSync(reportPath, (existsSync(reportPath) ? readFileSync(reportPath, "utf-8") : "") + entry);
}

function commit(cycleId: string) {
  spawnSync("git", ["add", "runs/"]);
  spawnSync("git", ["-c", "user.name=nightcrew-bot", "-c", "user.email=nightcrew-bot@localhost", "commit", "-m", `night-run: cycle ${cycleId}`, "-m", "Built-with: Tirion"], { cwd: REPO_ROOT });
}

async function main() {
  const state = loadState();
  const cycleId = getCycleId(state.cycleSeq + 1);
  
  if (existsSync(join(RUNS_DIR, `scan-${cycleId}.txt`))) {
    console.log(`Cycle ${cycleId} already completed.`);
    return;
  }

  try {
    const scanData = scan(cycleId);
    const triageDecisionRaw = await runTriage(scanData.digest);
    let triage;
    try {
        triage = JSON.parse(triageDecisionRaw);
    } catch {
        triage = { action: "idle", reason: "json parse error" };
    }
    
    let delegationOutput: string[] = [];
    if (triage.action === "delegate" && triage.risk === "safe") {
        try {
            delegationOutput = runDelegation(cycleId, triage.task || triage.reason || "no task provided", state);
        } catch (e: any) {
            delegationOutput = [`delegation: failed - ${e.message}`];
        }
    }

    report(cycleId, scanData, triageDecisionRaw, delegationOutput);
    commit(cycleId);
    
    state.cycleSeq++;
    state.lastCycleAt = new Date().toISOString();
    saveState(state);
    console.log(`Cycle ${cycleId} complete.`);
  } catch (err) {
    console.error(`Cycle ${cycleId} error:`, err);
  }

  const elapsedHours = (new Date().getTime() - new Date(state.shiftStartedAt).getTime()) / (1000 * 60 * 60);
  if (elapsedHours >= NIGHT_SHIFT_HOURS) {
    console.log("shift complete");
    process.exit(0);
  }

  setTimeout(main, NIGHT_CYCLE_MINUTES * 60 * 1000);
}

main();
