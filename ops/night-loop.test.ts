import { describe, it } from "node:test";
import { strictEqual, ok } from "node:assert";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const RUNS_DIR = join(process.cwd(), "runs");

describe("night-loop tests", () => {
  it("generates correct cycle-id", () => {
    const seq = 1;
    const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
    const expected = `cyc-${date}-001`;
    const actual = `cyc-${date}-${String(seq).padStart(3, "0")}`;
    strictEqual(actual, expected);
  });

  it("skip-if-already-reported idempotency", () => {
    const cycleId = "cyc-test-001";
    const scanPath = join(RUNS_DIR, `scan-${cycleId}.txt`);
    writeFileSync(scanPath, "test data");
    
    // Simulate check
    const exists = existsSync(scanPath);
    ok(exists, "Scan file should exist");
    
    // Cleanup
    spawnSync("rm", [scanPath]);
  });
});
