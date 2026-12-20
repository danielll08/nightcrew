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
  const parsed: unknown = JSON.parse(readFileSync(stateFile, "utf-8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`DRILL STATE CORRUPT: ${stateFile} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

// The effect record stores execution counts, not booleans: a doubled effect is
// visible as count 2. The verdict demands exactly 1 for every key and no stray keys.
export function evaluateEffectRecord(record: Record<string, unknown>): { counts: Record<DrillKey, number>; exactlyOnce: boolean; unexpectedKeys: string[] } {
  const counts = Object.fromEntries(
    DRILL_KEYS.map(k => {
      const value = record[k];
      return [k, typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0];
    })
  ) as Record<DrillKey, number>;
  const unexpectedKeys = Object.keys(record).filter(k => !(DRILL_KEYS as readonly string[]).includes(k));
  const exactlyOnce = unexpectedKeys.length === 0 && DRILL_KEYS.every(k => counts[k] === 1);
  return { counts, exactlyOnce, unexpectedKeys };
}

function readDrillLog(drillRunsDir: string): string {
  if (!existsSync(drillRunsDir)) return "";
  // The journal names files by UTC date; a run spanning UTC midnight has two.
  const logFiles = readdirSync(drillRunsDir).filter(f => f.startsWith("nightshift-")).sort();
  return logFiles.map(f => {
    try {
      return readFileSync(join(drillRunsDir, f), "utf-8");
    } catch {
      return "";
    }
  }).join("");
}

type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };

function spawnWorker(workerPath: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [workerPath], { stdio: ["ignore", "inherit", "pipe"], env });
  let stderrText = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString();
    process.stderr.write(chunk);
  });
  const exitState: { info: ExitInfo | null } = { info: null };
  const exitPromise = new Promise<ExitInfo>(resolveExit => {
    child.once("exit", (code, signal) => {
      exitState.info = { code, signal };
      resolveExit(exitState.info);
    });
  });
  return { child, exitPromise, exitInfo: () => exitState.info, stderrText: () => stderrText };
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
      const stderr = worker.stderrText();
      if (stderr.includes("DRILL GATE TIMEOUT")) {
        throw new Error(
          `DRILL SETUP FAILURE: worker exited (code ${childExit.code}) because it hit the k3 gate timeout — ` +
          `the parent did not reach the crash point before the worker's gate deadline.`
        );
      }
      if (/Cannot find module|ERR_MODULE_NOT_FOUND/.test(stderr)) {
        throw new Error(
          `DRILL SETUP FAILURE: worker exited (code ${childExit.code}) before step k2/k3 — ` +
          `dependencies are probably missing. Run "npm install" first, then retry.`
        );
      }
      throw new Error(
        `DRILL SETUP FAILURE: worker exited (code ${childExit.code}) before step k2/k3. ` +
        `Worker stderr tail: ${stderr.trim().split("\n").slice(-5).join(" | ") || "(empty)"}`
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

  // The crash is only meaningful if the first child persisted a checkpoint: without it
  // the resume child would start from scratch and resume would never be exercised.
  type CheckpointEvidence = { superstep: number; completedNodeIds: string[] };
  function readCheckpointEvidence(): CheckpointEvidence | null {
    const file = join(drillRunsDir, "checkpoint.json");
    if (!existsSync(file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf-8"));
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      if (typeof parsed.superstep !== "number" || !Array.isArray(parsed.completedNodeIds)) return null;
      // A checkpoint written after full completion cannot stand in for mid-run evidence.
      if (parsed.phase === "finished") return null;
      const completedNodeIds = parsed.completedNodeIds.filter((id: unknown): id is string => typeof id === "string");
      if (completedNodeIds.includes("test")) return null;
      return { superstep: parsed.superstep, completedNodeIds };
    } catch {
      return null;
    }
  }
  let checkpointBeforeKill: CheckpointEvidence | null = null;
  const checkpointDeadline = Date.now() + 5000;
  while (Date.now() < checkpointDeadline) {
    const evidence = readCheckpointEvidence();
    if (evidence && evidence.completedNodeIds.includes("update")) {
      checkpointBeforeKill = evidence;
      break;
    }
    await new Promise(r => setTimeout(r, 20));
  }
  if (checkpointBeforeKill === null) {
    try { process.kill(child.pid!, "SIGKILL"); } catch { /* already gone */ }
    await worker.exitPromise;
    throw new Error(
      "DRILL INVALID: checkpoint.json was never written by the first child before the crash — " +
      "the second child would run from scratch, so resume would not be tested."
    );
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
  let effectRecord: Record<string, unknown> = {};
  let stateError: string | null = null;
  try {
    effectRecord = readEffectRecord(join(drillRunsDir, "drill-state.json"));
  } catch (err: any) {
    stateError = err instanceof Error ? err.message : String(err);
  }
  const { counts, exactlyOnce: countsExactlyOnce, unexpectedKeys } = evaluateEffectRecord(effectRecord);
  const exactlyOnce = stateError === null && countsExactlyOnce;
  const guardHits = stepLines.filter(l => l.includes("guard hit ")).length;
  const attempts = stepLines.filter(l => l.includes("attempt ")).length;
  const k2Idx = lines.findIndex(l => l.includes(K2_WITNESS));
  const crashIdx = lines.findIndex(l => l.includes("SIGKILL"));
  const resumeIdx = lines.findIndex(l => l.includes("restarting"));
  const checkpointResumeIdx = lines.findIndex(l => l.includes("[RESUME] resuming from checkpoint"));
  const k4DoneIdx = lines.findIndex(l => l.includes("report completed k4"));
  const validCrash = k2Idx >= 0 && crashIdx > k2Idx && resumeIdx > crashIdx;
  // Evidence that the resume child genuinely loaded the checkpoint written by the
  // first child and finished the remaining steps after loading it.
  const validResume = checkpointBeforeKill !== null && checkpointResumeIdx > resumeIdx && k4DoneIdx > checkpointResumeIdx;

  console.log("Note: omega emits [OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT] because this drill configures no durable " +
    "tool journal. In this drill k3 re-runs on resume because it had not finished in the superstep-2 checkpoint; " +
    "per omega-core's workflow-tool-node-journal.js, tools declared idempotent: true (or read-only) re-run " +
    "without journaling even when a journal is configured. The application-level idempotency guard in " +
    "drill-worker.ts keeps effect writes exactly-once despite that re-run. Guard hits are deterministically 0 " +
    "in this live drill (the pre-write k3 gate means the resumed run never reaches the guard); guard-hit " +
    "absorption is demonstrated by the unit test instead.");
  console.log("PROOF SUMMARY:");
  DRILL_KEYS.forEach(k => console.log(`- ${k} count: ${counts[k]}`));
  console.log(`- Effect record (drill-state.json): k1..k4 ${exactlyOnce ? "exactly-once" : "NOT exactly-once"}`);
  if (stateError) console.log(`- State read error: ${stateError}`);
  if (unexpectedKeys.length > 0) console.log(`- Unexpected state keys: ${unexpectedKeys.join(", ")}`);
  console.log(`- Checkpoint before crash: superstep ${checkpointBeforeKill!.superstep}, completed [${checkpointBeforeKill!.completedNodeIds.join(", ")}]`);
  console.log(`- Resume child loaded checkpoint: ${checkpointResumeIdx > resumeIdx}`);
  console.log(`- Step re-runs absorbed by idempotency guard: ${guardHits}`);
  console.log(`- Step attempts observed: ${attempts}`);
  console.log("- Exactly-once:", exactlyOnce);
  console.log("- Valid crash sequence:", validCrash);
  console.log("- Valid resume sequence:", validResume);

  // Clean up drill scratch files on successful completion, keeping the journal only on failure.
  if (exactlyOnce && validCrash && validResume) {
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
