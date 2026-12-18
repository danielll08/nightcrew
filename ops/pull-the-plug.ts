import { spawn } from "node:child_process";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync, rmSync, readdirSync, mkdirSync } from "node:fs";
import { Journal } from "../core/journal.ts";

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

  console.log("Starting drill...");
  // Ensure we use the correct node path and pass the script
  const child = spawn(process.execPath, [workerPath], { stdio: "inherit", env: { ...process.env, NIGHT_RUNS_DIR: drillRunsDir } });

  // Wait for step 2 (update) to complete — with early-exit and timeout guards,
  // so a broken setup fails fast with a clear message instead of hanging forever
  let completed = false;
  let childExited = false;
  let childExitCode: number | null = null;
  child.on('exit', (code) => { childExited = true; childExitCode = code; });
  const waitStart = Date.now();
  const WAIT_TIMEOUT_MS = 60000;
  while (!completed) {
    if (childExited) {
      throw new Error(
        `DRILL SETUP FAILURE: worker exited (code ${childExitCode}) before step k2 — ` +
        `dependencies are probably missing. Run "npm install" first, then retry.`
      );
    }
    if (Date.now() - waitStart > WAIT_TIMEOUT_MS) {
      try { process.kill(child.pid!, "SIGKILL"); } catch { /* already gone */ }
      throw new Error(
        `DRILL TIMEOUT: step k2 did not complete within ${WAIT_TIMEOUT_MS / 1000}s — ` +
        `the worker may be stuck. Check that "npm install" completed and omega packages resolve.`
      );
    }
    await new Promise(r => setTimeout(r, 20));
    // Look for the log file in drillRunsDir
    if (existsSync(drillRunsDir)) {
      const logFiles = readdirSync(drillRunsDir);
      const logFile = logFiles.find(f => f.startsWith("nightshift-"));
      if (logFile) {
        try {
          const logs = readFileSync(join(drillRunsDir, logFile), "utf-8");
          if (logs.includes("update completed k2")) {
            completed = true;
          }
        } catch (e) {
          // ignore
        }
      }
    }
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

  // Wait for child to exit
  await new Promise(r => {
    child.on('exit', () => r(null));
  });

  console.log("Resuming...");
  journal.write("resume", "restarting");
  const resumeChild = spawn(process.execPath, [workerPath], { stdio: "inherit", env: { ...process.env, NIGHT_RUNS_DIR: drillRunsDir } });

  // Wait for the resume child to exit
  await new Promise(r => {
    resumeChild.on('exit', () => r(null));
  });

  const postResumeFiles = readdirSync(drillRunsDir);
  const logFile = postResumeFiles.find(f => f.startsWith("nightshift-"));
  const logs = readFileSync(join(drillRunsDir, logFile!), "utf-8");
  const lines = logs.split("\n");
  const stepLines = lines.filter(l => l.includes("[STEP]"));

  const keys = ["k1","k2","k3","k4"];
  const counts = Object.fromEntries(keys.map(k => [k, stepLines.filter(l => l.includes(`completed ${k}`)).length]));
  const exactlyOnce = keys.every(k => counts[k] === 1);
  const crashIdx = lines.findIndex(l => l.includes("SIGKILL"));
  const resumeIdx = lines.findIndex(l => l.includes("restarting"));
  const k2Idx = lines.findIndex(l => l.includes("update completed k2"));
  const validCrash = crashIdx > k2Idx && resumeIdx > crashIdx;

  console.log("PROOF SUMMARY:");
  keys.forEach(k => console.log(`- ${k} count: ${counts[k]}`));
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

if (process.argv[1] === new URL(import.meta.url).pathname) {
  runDrill(join(process.cwd(), "ops/drill-worker.ts")).then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}
