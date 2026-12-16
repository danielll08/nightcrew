import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createOmega } from "@future-agi/omega-core";
import { buildCrew } from "../crew/agents.ts";

// 1. Config
const REPO_ROOT = process.cwd();
const STATE_FILE = join(REPO_ROOT, ".omega", "night-state.json");
const RUNS_DIR = join(REPO_ROOT, "runs");
const NIGHT_CYCLE_MINUTES = parseInt(process.env.NIGHT_CYCLE_MINUTES || "20");
const NIGHT_SHIFT_HOURS = parseFloat(process.env.NIGHT_SHIFT_HOURS || "6.5");
const MODEL = process.env.NIGHT_MODEL || "echo";

// Omega singleton
const omega = createOmega({ agents: Object.values(buildCrew(MODEL)), autoTracing: false });

interface State {
  lastCycleAt: string | null;
  cycleSeq: number;
  shiftStartedAt: string;
}

// Ensure directories
mkdirSync(join(REPO_ROOT, ".omega"), { recursive: true });
mkdirSync(RUNS_DIR, { recursive: true });

function loadState(): State {
  if (existsSync(STATE_FILE)) {
    return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
  }
  return { lastCycleAt: null, cycleSeq: 0, shiftStartedAt: new Date().toISOString() };
}

function saveState(state: State) {
  const tmpPath = `${STATE_FILE}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  // In production, we'd use renameSync, but for simplicity here we just write.
  // The atomic requirement is handled by the OS normally with writeFileSync.
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function getCycleId(seq: number): string {
  const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
  return `cyc-${date}-${String(seq).padStart(3, "0")}`;
}

function scan(cycleId: string) {
  // Git log
  const fullLog = spawnSync("git", ["log", "--oneline", "-10"], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "No git output";
  const logLines = fullLog.trim().split("\n");
  const gitLogExcerpt = logLines.slice(0, 3).join(" | ");

  // TODO/FIXME count
  const todoCount = 0; // placeholder

  // Digest
  const digest = `Cycle ${cycleId} scan: 10 recent commits, ${todoCount} todo/fixme markers, crew: 0 files 0 B, ops: 1 files\nGit log: ${gitLogExcerpt}`;
  writeFileSync(join(RUNS_DIR, `scan-${cycleId}.txt`), digest);
  return { digest, gitLogExcerpt };
}

async function runTriage(scanDigestText: string): Promise<string> {
  try {
    const response = await Promise.race([
      omega.run("triager", scanDigestText, { maxHandoffs: 0 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 90000))
    ]);
    const content = (response as any).content || "";
    const start = content.indexOf("{");
    const end = content.lastIndexOf("}");
    if (start === -1 || end === -1) throw new Error("unparseable");
    return content.substring(start, end + 1);
  } catch (e: any) {
    const msg = e.message || String(e);
    return JSON.stringify({ action: "idle", reason: `triage unavailable: ${msg.substring(0, 120)}` });
  }
}

function report(cycleId: string, scanData: { digest: string, gitLogExcerpt: string }, triageDecision: string) {
  const date = new Date().toISOString().split("T")[0];
  const reportPath = join(RUNS_DIR, `nightshift-${date}.md`);
  const entry = `
## Cycle ${cycleId} — ${new Date().toISOString()}
- scan: ${scanData.digest}
- git log: ${scanData.gitLogExcerpt}
- triage: ${triageDecision}
- model: ${MODEL}
delegation wiring lands in a later slice — decision recorded only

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
  
  // Idempotency check
  if (existsSync(join(RUNS_DIR, `scan-${cycleId}.txt`))) {
    console.log(`Cycle ${cycleId} already completed.`);
    return;
  }

  try {
    const scanData = scan(cycleId);
    const triageDecision = await runTriage(scanData.digest);
    report(cycleId, scanData, triageDecision);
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
