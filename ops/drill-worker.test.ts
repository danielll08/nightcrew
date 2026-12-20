import { test } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { performDrill } from "./drill-worker.ts";

function readLog(dir: string): string {
  const logFile = readdirSync(dir).find(f => f.startsWith("nightshift-"));
  assert.ok(logFile, "journal log file should exist");
  return readFileSync(join(dir, logFile), "utf-8");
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

test("drill-worker completes the workflow", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    await withoutGate(() => performDrill(dir));
    assert.ok(existsSync(join(dir, "drill-state.json")));
    const state = JSON.parse(readFileSync(join(dir, "drill-state.json"), "utf-8"));
    assert.deepEqual(state, { k1: true, k2: true, k3: true, k4: true });
    const log = readLog(dir);
    assert.match(log, /attempt triage k1/);
    assert.match(log, /attempt report k4/);
    assert.doesNotMatch(log, /guard hit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("drill-worker records guard hits on re-execution and keeps effects once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    await withoutGate(() => performDrill(dir));
    await withoutGate(() => performDrill(dir));
    const state = JSON.parse(readFileSync(join(dir, "drill-state.json"), "utf-8"));
    assert.deepEqual(state, { k1: true, k2: true, k3: true, k4: true });
    const log = readLog(dir);
    const attempts = log.split("\n").filter(l => l.includes("attempt ")).length;
    const guardHits = log.split("\n").filter(l => l.includes("guard hit ")).length;
    assert.equal(attempts, 8);
    assert.equal(guardHits, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
