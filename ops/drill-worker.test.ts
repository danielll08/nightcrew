import { test } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { performDrill, recordDrillEffect } from "./drill-worker.ts";
import { evaluateEffectRecord } from "./pull-the-plug.ts";

function readLog(dir: string): string {
  const logFiles = readdirSync(dir).filter(f => f.startsWith("nightshift-")).sort();
  assert.ok(logFiles.length > 0, "journal log file should exist");
  return logFiles.map(f => readFileSync(join(dir, f), "utf-8")).join("");
}

async function withoutGate<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.NIGHT_DRILL_K3_GATE_FILE;
  delete process.env.NIGHT_DRILL_K3_GATE_FILE;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.NIGHT_DRILL_K3_GATE_FILE;
    else process.env.NIGHT_DRILL_K3_GATE_FILE = previous;
  }
}

test("drill-worker completes the workflow with effect counts of 1 and a saved checkpoint", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    await withoutGate(() => performDrill(dir));
    assert.ok(existsSync(join(dir, "drill-state.json")));
    const state = JSON.parse(readFileSync(join(dir, "drill-state.json"), "utf-8"));
    assert.deepEqual(state, { k1: 1, k2: 1, k3: 1, k4: 1 });
    assert.ok(existsSync(join(dir, "checkpoint.json")), "checkpoint.json should be written during the run");
    const checkpoint = JSON.parse(readFileSync(join(dir, "checkpoint.json"), "utf-8"));
    assert.equal(checkpoint.phase, "finished");
    assert.deepEqual(checkpoint.completedNodeIds, ["input", "triage", "update", "test", "report", "output"]);
    const log = readLog(dir);
    assert.match(log, /attempt triage k1/);
    assert.match(log, /attempt report k4/);
    assert.match(log, /checkpoint saved superstep/);
    assert.doesNotMatch(log, /guard hit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("drill-worker resumes from a saved checkpoint without re-running completed effects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    await withoutGate(() => performDrill(dir));
    await withoutGate(() => performDrill(dir));
    const state = JSON.parse(readFileSync(join(dir, "drill-state.json"), "utf-8"));
    assert.deepEqual(state, { k1: 1, k2: 1, k3: 1, k4: 1 });
    const log = readLog(dir);
    assert.match(log, /resuming from checkpoint superstep 5/);
    const attempts = log.split("\n").filter(l => l.includes("attempt ")).length;
    const guardHits = log.split("\n").filter(l => l.includes("guard hit ")).length;
    // First run attempts k1..k4 once; the finished checkpoint resumes with nothing left to run.
    assert.equal(attempts, 4);
    assert.equal(guardHits, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("drill-worker guard absorbs re-execution on a full restart and keeps counts at 1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    await withoutGate(() => performDrill(dir));
    // Remove the checkpoint so the second run restarts from scratch and re-attempts every step.
    unlinkSync(join(dir, "checkpoint.json"));
    await withoutGate(() => performDrill(dir));
    const state = JSON.parse(readFileSync(join(dir, "drill-state.json"), "utf-8"));
    assert.deepEqual(state, { k1: 1, k2: 1, k3: 1, k4: 1 });
    const log = readLog(dir);
    const attempts = log.split("\n").filter(l => l.includes("attempt ")).length;
    const guardHits = log.split("\n").filter(l => l.includes("guard hit ")).length;
    assert.equal(attempts, 8);
    assert.equal(guardHits, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recordDrillEffect counts two real writes for one key as 2 and the verdict rejects it red", () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    // Simulate an unguarded omega re-run writing the same effect twice through the
    // production write path. Reverting the increment to an assignment of 1 must fail here.
    recordDrillEffect(dir, "k1");
    recordDrillEffect(dir, "k1");
    const state = JSON.parse(readFileSync(join(dir, "drill-state.json"), "utf-8"));
    assert.equal(state.k1, 2);
    const verdict = evaluateEffectRecord(state);
    assert.equal(verdict.counts.k1, 2);
    assert.equal(verdict.exactlyOnce, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
