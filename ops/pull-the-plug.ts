import { spawn } from "node:child_process";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { Journal } from "../core/journal.ts";

const runsDir = join(process.cwd(), "runs");

// Clean up previous run files
const files = readdirSync(runsDir);
for (const file of files) {
  if (file.startsWith("nightshift-") || file === "drill-state.json" || file === "checkpoint.json") {
    rmSync(join(runsDir, file));
  }
}

const journal = new Journal(runsDir);
// Use the absolute path to drill-worker.ts
const workerPath = join(process.cwd(), "ops/drill-worker.ts");

console.log("Starting drill...");
// Ensure we use the correct node path and pass the script
const child = spawn(process.execPath, [workerPath], { stdio: "inherit" });

// Wait for step 2 (update) to complete
let completed = false;
while (!completed) {
  await new Promise(r => setTimeout(r, 20));
  // Look for the log file
  const logFiles = readdirSync(runsDir);
  const logFile = logFiles.find(f => f.startsWith("nightshift-"));
  if (logFile) {
    try {
      const logs = readFileSync(join(runsDir, logFile), "utf-8");
      if (logs.includes("update completed k2")) {
        completed = true;
      }
    } catch (e) {
      // ignore
    }
  }
}

console.log("Crashing child...");
try {
  process.kill(child.pid!, "SIGKILL");
} catch (e: any) {
  if (e.code === 'ESRCH') {
    console.log("DRILL INVALID: worker finished before kill — steps too fast or polling too slow");
    process.exit(1);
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
const resumeChild = spawn(process.execPath, [workerPath], { stdio: "inherit" });
  
// Wait for the resume child to exit
await new Promise(r => {
  resumeChild.on('exit', () => r(null));
});
  
const postResumeFiles = readdirSync(runsDir);
const logFile = postResumeFiles.find(f => f.startsWith("nightshift-"));
const logs = readFileSync(join(runsDir, logFile!), "utf-8");
const lines = logs.split("\n");
const stepLines = lines.filter(l => l.includes("[STEP]"));

console.log("PROOF SUMMARY:");
console.log("- Workflow reached completion:", lines.some(l => l.includes("report completed k4")));
const counts: Record<string, number> = {};
stepLines.forEach(l => {
    const match = l.match(/completed (k\d)/);
    if (match) counts[match[1]] = (counts[match[1]] || 0) + 1;
});
const exactlyOnce = Object.values(counts).every(c => c === 1);
console.log("- Exactly-once:", exactlyOnce);
console.log("- Resume did not restart from k1:", counts["k1"] === 1);
console.log(logs);

process.exit(exactlyOnce ? 0 : 1);
