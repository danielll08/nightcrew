import { test } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { evaluateEffectRecord, readEffectRecord, runDrill } from "./pull-the-plug.ts";

test("effect record proof requires k1..k4 each present once", () => {
  const complete = evaluateEffectRecord({ k1: true, k2: true, k3: true, k4: true });
  assert.equal(complete.exactlyOnce, true);
  assert.deepEqual(complete.counts, { k1: 1, k2: 1, k3: 1, k4: 1 });

  const missing = evaluateEffectRecord({ k1: true, k2: true, k3: true });
  assert.equal(missing.exactlyOnce, false);
  assert.equal(missing.counts.k4, 0);

  const falseValue = evaluateEffectRecord({ k1: true, k2: false, k3: true, k4: true });
  assert.equal(falseValue.exactlyOnce, false);
  assert.equal(falseValue.counts.k2, 0);

  const empty = evaluateEffectRecord({});
  assert.equal(empty.exactlyOnce, false);
});

test("readEffectRecord returns empty object when no state file exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-proof-"));
  try {
    assert.deepEqual(readEffectRecord(join(dir, "missing.json")), {});
    const stateFile = join(dir, "drill-state.json");
    writeFileSync(stateFile, JSON.stringify({ k1: true, k2: true, k3: true, k4: true }));
    assert.equal(evaluateEffectRecord(readEffectRecord(stateFile)).exactlyOnce, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pull-the-plug completes the drill successfully", async () => {
  const workerPath = join(process.cwd(), "ops/drill-worker.ts");
  const success = await runDrill(workerPath);
  assert.ok(success);
});
