import { test } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { evaluateEffectRecord, readEffectRecord, runDrill } from "./pull-the-plug.ts";
import { recordDrillEffect } from "./drill-worker.ts";

test("effect record proof requires k1..k4 each present and counted exactly once", () => {
  const complete = evaluateEffectRecord({ k1: 1, k2: 1, k3: 1, k4: 1 });
  assert.equal(complete.exactlyOnce, true);
  assert.deepEqual(complete.counts, { k1: 1, k2: 1, k3: 1, k4: 1 });
  assert.deepEqual(complete.unexpectedKeys, []);

  const missing = evaluateEffectRecord({ k1: 1, k2: 1, k3: 1 });
  assert.equal(missing.exactlyOnce, false);
  assert.equal(missing.counts.k4, 0);

  // A double-executed effect must be visible as count 2 and fail the verdict.
  const doubled = evaluateEffectRecord({ k1: 2, k2: 1, k3: 1, k4: 1 });
  assert.equal(doubled.exactlyOnce, false);
  assert.equal(doubled.counts.k1, 2);

  // Unexpected keys mean the effect record is not the expected exactly-once shape.
  const extra = evaluateEffectRecord({ k1: 1, k2: 1, k3: 1, k4: 1, k5: 1 });
  assert.equal(extra.exactlyOnce, false);
  assert.deepEqual(extra.unexpectedKeys, ["k5"]);

  // Booleans and invalid values are not execution counts.
  const booleans = evaluateEffectRecord({ k1: true, k2: true, k3: true, k4: true });
  assert.equal(booleans.exactlyOnce, false);
  assert.equal(booleans.counts.k1, 0);

  const empty = evaluateEffectRecord({});
  assert.equal(empty.exactlyOnce, false);
});

test("readEffectRecord returns empty object when missing and throws on corrupt JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-proof-"));
  try {
    assert.deepEqual(readEffectRecord(join(dir, "missing.json")), {});
    const stateFile = join(dir, "drill-state.json");
    writeFileSync(stateFile, JSON.stringify({ k1: 1, k2: 1, k3: 1, k4: 1 }));
    assert.equal(evaluateEffectRecord(readEffectRecord(stateFile)).exactlyOnce, true);
    writeFileSync(stateFile, "{not valid json");
    assert.throws(() => readEffectRecord(stateFile));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Builds a fake worker that speaks the drill parent's handshake and injects an
// arbitrary drill-state.json payload on the resume child. A null payload means
// drill-state.json is never written.
function makeFailingWorker(prefix: string, statePayload: string | null): { workerPath: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const workerPath = join(dir, "fake-worker.mjs");
  const script = `
import { appendFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.NIGHT_RUNS_DIR;
const date = new Date().toISOString().split("T")[0];
const log = join(dir, \`nightshift-\${date}.log\`);
const phaseFile = join(dir, "phase");
const ts = () => new Date().toISOString();
if (!existsSync(phaseFile)) {
  writeFileSync(phaseFile, "1");
  writeFileSync(join(dir, "checkpoint.json"), JSON.stringify({ superstep: 2, completedNodeIds: ["input", "triage", "update"] }));
  appendFileSync(log, \`[\${ts()}] [RESUME] starting fresh run (no checkpoint)\\n\`);
  appendFileSync(log, \`[\${ts()}] [STEP] update completed k2\\n\`);
  appendFileSync(log, \`[\${ts()}] [STEP] waiting test k3 for go-ahead\\n\`);
  setInterval(() => {}, 1000);
} else {
  appendFileSync(log, \`[\${ts()}] [RESUME] resuming from checkpoint superstep 2\\n\`);
  appendFileSync(log, \`[\${ts()}] [STEP] report completed k4\\n\`);
  const state = ${JSON.stringify(statePayload)};
  if (state !== null) writeFileSync(join(dir, "drill-state.json"), state);
  process.exit(0);
}
`;
  writeFileSync(workerPath, script);
  return { workerPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function cleanupDrillDir(): void {
  rmSync(join(process.cwd(), "runs", "drill"), { recursive: true, force: true });
}

test("pull-the-plug completes the drill successfully (happy path green)", async () => {
  const workerPath = join(process.cwd(), "ops/drill-worker.ts");
  try {
    const success = await runDrill(workerPath);
    assert.ok(success);
  } finally {
    cleanupDrillDir();
  }
});

test("failure injection: doubled effect count produces red verdict and non-zero exit", async () => {
  // Produce the doubled state through the real production write path so the
  // regression from increment to overwrite falsifies this test as well.
  const stateDir = mkdtempSync(join(tmpdir(), "drill-fail-double-state-"));
  let doubledState: string;
  try {
    recordDrillEffect(stateDir, "k1");
    recordDrillEffect(stateDir, "k1");
    recordDrillEffect(stateDir, "k2");
    recordDrillEffect(stateDir, "k3");
    recordDrillEffect(stateDir, "k4");
    doubledState = readFileSync(join(stateDir, "drill-state.json"), "utf-8");
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
  const fake = makeFailingWorker("drill-fail-double-", doubledState);
  try {
    await assert.rejects(() => runDrill(fake.workerPath), /Drill verification failed/);
    const script = `import { runDrill } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "ops/pull-the-plug.ts")).href)}; runDrill(${JSON.stringify(fake.workerPath)}).then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      encoding: "utf-8",
    });
    assert.notEqual(result.status, 0, "CLI must exit non-zero on a doubled effect count");
  } finally {
    fake.cleanup();
    cleanupDrillDir();
  }
});

test("failure injection: corrupt drill-state.json produces red verdict, never green", async () => {
  const fake = makeFailingWorker("drill-fail-corrupt-", "{not valid json");
  try {
    await assert.rejects(() => runDrill(fake.workerPath), /Drill verification failed/);
    // Also check the evaluator/summary path directly: corrupt file is never empty-green.
    assert.throws(() => readEffectRecord(join(process.cwd(), "runs", "drill", "drill-state.json")));
  } finally {
    fake.cleanup();
    cleanupDrillDir();
  }
});

test("failure injection: missing drill-state.json produces red verdict, never green", async () => {
  const fake = makeFailingWorker("drill-fail-missing-", null);
  try {
    await assert.rejects(() => runDrill(fake.workerPath), /Drill verification failed/);
  } finally {
    fake.cleanup();
    cleanupDrillDir();
  }
});

test("failure injection: harness fails loudly when no checkpoint was written before kill", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-fail-nocheckpoint-"));
  const workerPath = join(dir, "fake-worker.mjs");
  // Same handshake, but never writes checkpoint.json: parent must refuse to call it a drill.
  writeFileSync(workerPath, `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.NIGHT_RUNS_DIR;
const date = new Date().toISOString().split("T")[0];
const log = join(dir, \`nightshift-\${date}.log\`);
const phaseFile = join(dir, "phase");
const ts = () => new Date().toISOString();
if (!existsSync(phaseFile)) {
  writeFileSync(phaseFile, "1");
  appendFileSync(log, \`[\${ts()}] [RESUME] starting fresh run (no checkpoint)\\n\`);
  appendFileSync(log, \`[\${ts()}] [STEP] update completed k2\\n\`);
  appendFileSync(log, \`[\${ts()}] [STEP] waiting test k3 for go-ahead\\n\`);
  setInterval(() => {}, 1000);
} else {
  process.exit(0);
}
`);
  try {
    await assert.rejects(() => runDrill(workerPath), /checkpoint\.json was never written/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanupDrillDir();
  }
});
