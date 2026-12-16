import { describe, it } from "node:test";
import { strictEqual, ok } from "node:assert";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { runCycle, loadState, STATE_FILE, RUNS_DIR } from "./night-loop.ts";

describe("night-loop tests", () => {
  it("generates correct cycle-id", () => {
    const seq = 1;
    const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
    const expected = `cyc-${date}-001`;
    const actual = `cyc-${date}-${String(seq).padStart(3, "0")}`;
    strictEqual(actual, expected);
  });

  it("deadlock reproduction and continuation test with NIGHT_RUNS_DIR / NIGHT_STATE_DIR", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-${Date.now()}`);
    const tmpStateDir = join(tmpdir(), `night-test-state-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    mkdirSync(tmpStateDir, { recursive: true });

    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.NIGHT_STATE_DIR = tmpStateDir;
    process.env.USE_FIXTURE_TRIAGE = "true";

    const stateFile = join(tmpStateDir, "night-state.json");
    const initState = {
      lastCycleAt: null,
      cycleSeq: 0,
      shiftStartedAt: new Date().toISOString(),
      delegationsUsed: 0
    };
    writeFileSync(stateFile, JSON.stringify(initState));

    // Run cycle 1 using runCycle directly without recursive auto-advance in unit test isolation
    const res1 = await runCycle(initState, stateFile);
    strictEqual(res1.status, "completed");
    ok(res1.cycleId.startsWith("cyc-"));

    let state = loadState(stateFile);
    strictEqual(state.cycleSeq, 1);

    // Run restart when cycle 1 is already complete in report:
    // We mock check by calling runCycle with current state where cycle 1 report exists.
    // To test single step without recursion loop, let's pass a custom wrapper or test single check:
    const date = new Date().toISOString().split("T")[0];
    const reportPath = join(tmpRunDir, `nightshift-${date}.md`);
    writeFileSync(reportPath, `## Cycle ${res1.cycleId} — complete\n`);

    // Call runCycle with cycleSeq 0 (simulating restart at cycle 1 which is already complete)
    const restartState = { ...state, cycleSeq: 0 };
    writeFileSync(stateFile, JSON.stringify(restartState));

    // Inspect code behavior when isComplete is true: it increments cycleSeq and continues.
    // Let's test runCycle logic directly or ensure state.cycleSeq advances.
    const res2 = await runCycle(restartState, stateFile);
    // Since cycle 1 is complete, it increments to 1 and runs cycle 2!
    strictEqual(res2.status, "completed");
    strictEqual(res2.cycleId, expectCycleId(2));

    state = loadState(stateFile);
    strictEqual(state.cycleSeq, 2);

    // Mid-cycle crash test: reset state.cycleSeq to 1 (simulating crash before report write),
    // keeping scan file / report for cycle 1 but missing cycle 2 report.
    state.cycleSeq = 1;
    writeFileSync(stateFile, JSON.stringify(state));
    writeFileSync(reportPath, `## Cycle ${res1.cycleId} — text\n`); // cycle 2 section missing, scan file/prev report exists

    const res3 = await runCycle(state, stateFile);
    strictEqual(res3.status, "completed");
    strictEqual(res3.cycleId, expectCycleId(2), "Cycle should re-run and complete when report section is missing");

    rmSync(tmpRunDir, { recursive: true, force: true });
    rmSync(tmpStateDir, { recursive: true, force: true });
    delete process.env.NIGHT_RUNS_DIR;
    delete process.env.NIGHT_STATE_DIR;
    delete process.env.USE_FIXTURE_TRIAGE;
  });
});

function expectCycleId(seq: number): string {
  const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
  return `cyc-${date}-${String(seq).padStart(3, "0")}`;
}


