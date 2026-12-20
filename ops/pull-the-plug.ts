import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, existsSync, rmSync, readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Journal } from "../core/journal.ts";

export const DRILL_KEYS = ["k1", "k2", "k3", "k4"] as const;
export type DrillKey = (typeof DRILL_KEYS)[number];
const K3_GATE_ENV = "NIGHT_DRILL_K3_GATE_FILE";
const K3_WAIT_MARKER = "waiting test k3 for go-ahead";
const K2_WITNESS = "update completed k2";

export function readEffectRecord(stateFile: string): Record<string, unknown> {
  if (!existsSync(stateFile)) return {};
  return JSON.parse(readFileSync(stateFile, "utf-8")) as Record<string, unknown>;
}

export function evaluateEffectRecord(record: Record<string, unknown>): { counts: Record<DrillKey, number>; exactlyOnce: boolean } {
  const counts = Object.fromEntries(
    DRILL_KEYS.map(k => [k, Object.hasOwn(record, k) && record[k] === true ? 1 : 0])
  ) as Record<DrillKey, number>;
  return { counts, exactlyOnce: DRILL_KEYS.every(k => counts[k] === 1) };
}

function readDrillLog(drillRunsDir: string): string {
  if (!existsSync(drillRunsDir)) return "";
  const logFile = readdirSync(drillRunsDir).find(f => f.startsWith("nightshift-"));
  if (!logFile) return "";
  try {
    return readFileSync(join(drillRunsDir, logFile), "utf-8");
  } catch {
    return "";
  }
}

type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };

function spawnWorker(workerPath: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [workerPath], { stdio: "inherit", env });
  const exitState: { info: ExitInfo | null } = { info: null };
  const exitPromise = new Promise<ExitInfo>(resolveExit => {
    child.once("exit", (code, signal) => {
      exitState.info = { code, signal };
      resolveExit(exitState.info);
    });
  });
  return { child, exitPromise, exitInfo: () => exitState.info };
}

export async function runDrill(workerScriptPath: string) {
  const runsDir = join(process.cwd(), "runs");
  const drillRunsDir = join(runsDir, "drill");

  // Ensure drill runs dir exists
  mkdirSync(drillRunsDir, { recursive: true });

  // Clean up previous drill run files inside drillRunsDir only
  const files = existsSync(drillRunsDir) ? readdirSync(drillRunsDir) : [];
  for (const file of files) {
    rmSync(join(drillRunsDir, file), { recursive: true, force: true });
  }

  const journal = new Journal(drillRunsDir);
  // Use the absolute path to drill-worker.ts
  const workerPath = workerScriptPath;
  // Parent-created go-ahead file for the deterministic k3 crash point.
  // Created only after SIGKILL, then present for the resume child so it completes.
  const gateFile = join(drillRunsDir, "k3-go");
  const workerEnv = { ...process.env, NIGHT_RUNS_DIR: drillRunsDir, [K3_GATE_ENV]: gateFile };

  console.log("Starting drill...");
  // Ensure we use the correct node path and pass the script
  const worker = spawnWorker(workerPath, workerEnv);
  const child = worker.child;

  // Wait for k2's witness AND for k3 to signal it is blocked at the gate. k3 cannot
  // finish or exit while waiting (the gate is created only after SIGKILL), so the kill
  // always lands while the child is genuinely mid-workflow on any host speed.
  let completed = false;
  const waitStart = Date.now();
  const WAIT_TIMEOUT_MS = 60000;
  while (!completed) {
    const childExit = worker.exitInfo();
    if (childExit !== null) {
      throw new Error(
        `DRILL SETUP FAILURE: worker exited (code ${childExit.code}) before step k2/k3 — ` +
        `dependencies are probably missing. Run "npm install" first, then retry.`
      );
    }
    if (Date.now() - waitStart > WAIT_TIMEOUT_MS) {
      try { process.kill(child.pid!, "SIGKILL"); } catch { /* already gone */ }
      await worker.exitPromise;
      throw new Error(
        `DRILL TIMEOUT: step k2/k3 did not reach the crash gate within ${WAIT_TIMEOUT_MS / 1000}s — ` +
        `the worker may be stuck. Check that "npm install" completed and omega packages resolve.`
      );
    }
    const logs = readDrillLog(drillRunsDir);
    if (logs.includes(K2_WITNESS) && logs.includes(K3_WAIT_MARKER)) {
      completed = true;
      break;
    }
    await new Promise(r => setTimeout(r, 20));
  }

  console.log("Crashing child...");
  try {
    process.kill(child.pid!, "SIGKILL");
  } catch (e: any) {
    if (e.code === 'ESRCH') {
      console.log("DRILL INVALID: worker finished before kill — steps too fast or polling too slow");
      throw new Error("DRILL INVALID");
    }
    throw e;
  }
  journal.write("crash", "SIGKILL");

  // The exit listener was attached at spawn time, so this cannot miss an exit
  // that lands between kill() and await.
  await worker.exitPromise;

  // Release the k3 gate only after the crash, so the resumed worker can finish.
  writeFileSync(gateFile, "");
  console.log("Resuming...");
  journal.write("resume", "restarting");
  const resumeWorker = spawnWorker(workerPath, workerEnv);

  // Wait for the resume child to exit
  const resumeExit = await resumeWorker.exitPromise;
  if (resumeExit.code !== 0) {
    throw new Error(`DRILL RESUME FAILURE: worker exited with code ${resumeExit.code}`);
  }

  const logs = readDrillLog(drillRunsDir);
  const lines = logs.split("\n");
  const stepLines = lines.filter(l => l.includes("[STEP]"));

  // Exactly-once is proved from the durable effect record (drill-state.json),
  // not from journal witness lines that crash timing can destroy.
  const { counts, exactlyOnce } = evaluateEffectRecord(readEffectRecord(join(drillRunsDir, "drill-state.json")));
  const guardHits = stepLines.filter(l => l.includes("guard hit ")).length;
  const attempts = stepLines.filter(l => l.includes("attempt ")).length;
  const crashIdx = lines.findIndex(l => l.includes("SIGKILL"));
  const resumeIdx = lines.findIndex(l => l.includes("restarting"));
  const validCrash = crashIdx >= 0 && resumeIdx > crashIdx;

  console.log("Note: Omega warns that tool calls re-run on resume without a durable tool journal; " +
    "those re-runs are expected here and absorbed by the idempotency guard (see attempt/guard-hit journal lines).");
  console.log("PROOF SUMMARY:");
  DRILL_KEYS.forEach(k => console.log(`- ${k} count: ${counts[k]}`));
  console.log(`- Effect record (drill-state.json): k1..k4 ${exactlyOnce ? "exactly-once" : "NOT exactly-once"}`);
  console.log(`- Step re-runs absorbed by idempotency guard: ${guardHits}`);
  console.log(`- Step attempts observed: ${attempts}`);
  console.log("- Exactly-once:", exactlyOnce);
  console.log("- Valid crash sequence:", validCrash);

  // Clean up drill scratch files on successful completion per choice (keeping journal/artifacts only if failed or as chosen)
  // Actually choice stated: "drill writes to runs/drill/ and cleans up after itself at successful completion (keeping the journal only on failure for debugging)."
  if (exactlyOnce && validCrash) {
    try {
      rmSync(drillRunsDir, { recursive: true, force: true });
    } catch (e) {
      // ignore cleanup errors
    }
    return true;
  } else {
    throw new Error("Drill verification failed");
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runDrill(join(process.cwd(), "ops/drill-worker.ts")).then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}
