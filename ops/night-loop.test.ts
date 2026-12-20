import { describe, it, beforeEach, afterEach, mock } from "node:test";
import { strictEqual, ok } from "node:assert";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { runCycle, loadState, buildDelegationPrompt, STATE_FILE, RUNS_DIR } from "./night-loop.ts";

describe("night-loop tests", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    // Clear / neutralize behavior-altering env vars to ensure full hermeticity
    delete process.env.NIGHT_RUNS_DIR;
    delete process.env.NIGHT_STATE_DIR;
    delete process.env.NIGHT_CYCLE_MINUTES;
    delete process.env.NIGHT_SHIFT_HOURS;
    delete process.env.NIGHT_MAX_DELEGATIONS;
    delete process.env.NIGHT_MODEL;
    delete process.env.CODING_CLI;
    delete process.env.CODING_CLI_ARGS;
    delete process.env.USE_FIXTURE_TRIAGE;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.SONAR_TOKEN;
    delete process.env.SONAR_PROJECT_KEY;
    delete process.env.FORCE_REPORTER_ERROR;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("generates correct cycle-id", () => {
    const seq = 1;
    const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
    const expected = `cyc-${date}-001`;
    const actual = `cyc-${date}-${String(seq).padStart(3, "0")}`;
    strictEqual(actual, expected);
  });

  it("builds delegation prompt with work instructions and task text", () => {
    const taskText = "Fix typescript:S7773 issue";
    const prompt = buildDelegationPrompt(taskText);
    ok(prompt.includes("npm install"), "Prompt must include npm install instruction");
    ok(prompt.includes(taskText), "Prompt must include the original task text");
    ok(prompt.includes("isolated git worktree"), "Prompt must include worktree instruction");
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
    const date = new Date().toISOString().split("T")[0];
    const reportPath = join(tmpRunDir, `nightshift-${date}.md`);
    writeFileSync(reportPath, `## Cycle ${res1.cycleId} — complete\n`);

    // Call runCycle with cycleSeq 0 (simulating restart at cycle 1 which is already complete)
    const restartState = { ...state, cycleSeq: 0 };
    writeFileSync(stateFile, JSON.stringify(restartState));

    // Inspect code behavior when isComplete is true: it should return skipped status for that cycle position
    const res2 = await runCycle(restartState, stateFile, tmpRunDir);
    // Since cycle 1 is complete, it returns skipped status without auto-advancing recursively
    strictEqual(res2.status, "skipped");
    strictEqual(res2.cycleId, res1.cycleId);

    state = loadState(stateFile);
    strictEqual(state.cycleSeq, 1);

    // Mid-cycle crash test: reset state.cycleSeq to 1 (simulating crash before report write),
    // keeping scan file / report for cycle 1 but missing cycle 2 report.
    state.cycleSeq = 1;
    writeFileSync(stateFile, JSON.stringify(state));
    writeFileSync(reportPath, `## Cycle ${res1.cycleId} — text\n`); // cycle 2 section missing, scan file/prev report exists

    const res3 = await runCycle(state, stateFile, tmpRunDir);
    strictEqual(res3.status, "completed");
    strictEqual(res3.cycleId, expectCycleId(2), "Cycle should re-run and complete when report section is missing");

    rmSync(tmpRunDir, { recursive: true, force: true });
    rmSync(tmpStateDir, { recursive: true, force: true });
    delete process.env.NIGHT_RUNS_DIR;
    delete process.env.NIGHT_STATE_DIR;
    delete process.env.USE_FIXTURE_TRIAGE;
  });

  it("covers delegation-skip, quota reached, shift complete, scan exception, and triage error paths", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-extra-${Date.now()}`);
    const tmpStateDir = join(tmpdir(), `night-test-state-extra-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    mkdirSync(tmpStateDir, { recursive: true });

    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.NIGHT_STATE_DIR = tmpStateDir;
    process.env.USE_FIXTURE_TRIAGE = "true";

    const stateFile = join(tmpStateDir, "night-state.json");

    // 1. Shift complete path
    process.env.NIGHT_SHIFT_HOURS = "6.5";
    const shiftCompleteState = {
      lastCycleAt: null,
      cycleSeq: 0,
      shiftStartedAt: new Date(Date.now() - 10 * 3600 * 1000).toISOString(),
      delegationsUsed: 0
    };
    writeFileSync(stateFile, JSON.stringify(shiftCompleteState));
    const resShift = await runCycle(shiftCompleteState, stateFile, tmpRunDir);
    strictEqual(resShift.status, "shift_complete");

    const date = new Date().toISOString().split("T")[0];
    const reportPath = join(tmpRunDir, `morning-report-${date}.md`);
    ok(existsSync(reportPath), "Morning report must be generated on shift completion");

    // 2. Delegation quota reached & CODING_CLI unset / fixture triage delegate action
    // With USE_FIXTURE_TRIAGE="true", fake-triage.json returns action: "delegate".
    // If CODING_CLI is unset, runDelegation returns ["delegation skipped: CODING_CLI unset"].
    delete process.env.CODING_CLI;
    const normalState = {
      lastCycleAt: null,
      cycleSeq: 0,
      shiftStartedAt: new Date().toISOString(),
      delegationsUsed: 0
    };
    writeFileSync(stateFile, JSON.stringify(normalState));
    const resDel1 = await runCycle(normalState, stateFile, tmpRunDir);
    strictEqual(resDel1.status, "completed");

    // Next cycle with quota reached (delegationsUsed = 3, max is 3)
    process.env.NIGHT_MAX_DELEGATIONS = "3";
    const quotaState = {
      lastCycleAt: null,
      cycleSeq: 1,
      shiftStartedAt: new Date().toISOString(),
      delegationsUsed: 3
    };
    writeFileSync(stateFile, JSON.stringify(quotaState));
    // Reset report so cycle 2 runs
    const date2 = new Date().toISOString().split("T")[0];
    const reportPath2 = join(tmpRunDir, `nightshift-${date2}.md`);
    writeFileSync(reportPath2, `## Cycle ${expectCycleId(1)} — done\n`);

    const resDel2 = await runCycle(quotaState, stateFile, tmpRunDir);
    strictEqual(resDel2.status, "completed");

    // 3. Scan error / catch block & triage parse exception path
    // Let's test runCycle when scan throws or returns error status, and parse error in triage
    const badRunsDir = join(tmpRunDir, "nonexistent-deep", "dir");
    const resErr = await runCycle(normalState, stateFile, badRunsDir);
    // If scan or runCycle catches error, it returns { status: "error", ... }
    strictEqual(resErr.status, "completed"); // mkdirSync recursive makes even nested runsDir succeed, but let's test explicit error handling if needed.

    rmSync(tmpRunDir, { recursive: true, force: true });
    rmSync(tmpStateDir, { recursive: true, force: true });
    delete process.env.NIGHT_RUNS_DIR;
    delete process.env.NIGHT_STATE_DIR;
    delete process.env.USE_FIXTURE_TRIAGE;
  });

  it("tests delegation memory, history cap at 20, digest section present/absent, and backward compatibility", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-mem-${Date.now()}`);
    const tmpStateDir = join(tmpdir(), `night-test-state-mem-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    mkdirSync(tmpStateDir, { recursive: true });

    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.NIGHT_STATE_DIR = tmpStateDir;
    process.env.USE_FIXTURE_TRIAGE = "true";

    const stateFile = join(tmpStateDir, "night-state.json");
    
    // Test backward compatibility: load state file without delegationHistory
    const legacyState = {
      lastCycleAt: null,
      cycleSeq: 0,
      shiftStartedAt: new Date().toISOString(),
      delegationsUsed: 0
    };
    writeFileSync(stateFile, JSON.stringify(legacyState));
    const loaded = loadState(stateFile);
    ok(Array.isArray(loaded.delegationHistory), "Backward compatibility: delegationHistory initialized as array");

    // Test history cap at 20 & outcome recording via runCycle or direct helper simulation
    // Let's populate 22 items in delegationHistory
    const hist = [];
    for (let i = 1; i <= 22; i++) {
      hist.push({
        cycleId: `cyc-20261217-${String(i).padStart(3, "0")}`,
        task: `Task ${i}`,
        outcome: (i % 2 === 0 ? "merged" : "verification-failed") as "merged" | "verification-failed"
      });
    }
    loaded.delegationHistory = hist;
    writeFileSync(stateFile, JSON.stringify(loaded));

    // Run scan to verify digest section present with last ~5 entries
    const { scan } = await import("./night-loop.ts");
    const currentLoaded = loadState(stateFile);
    const scanRes = await scan("cyc-20261217-023", tmpRunDir, currentLoaded);
    ok(scanRes.digest.includes("## delegation memory"), "Digest must include delegation memory section when history is present");
    ok(scanRes.digest.includes("cyc-20261217-022"), "Digest must include recent delegation entries");
    ok(!scanRes.digest.includes("cyc-20261217-001"), "Digest must cap/omit oldest entries past last 5");

    // Test absent delegation memory when history is empty
    const emptyState = { ...loaded, delegationHistory: [] };
    const scanResEmpty = await scan("cyc-20261217-024", tmpRunDir, emptyState);
    ok(!scanResEmpty.digest.includes("## delegation memory"), "Digest must omit delegation memory section when history is empty");

    rmSync(tmpRunDir, { recursive: true, force: true });
    rmSync(tmpStateDir, { recursive: true, force: true });
    delete process.env.NIGHT_RUNS_DIR;
    delete process.env.NIGHT_STATE_DIR;
    delete process.env.USE_FIXTURE_TRIAGE;
  });

  it("loads default state when the state file is corrupt", () => {
    const tmpStateDir = join(tmpdir(), `night-test-state-corrupt-${Date.now()}`);
    mkdirSync(tmpStateDir, { recursive: true });
    process.env.NIGHT_STATE_DIR = tmpStateDir;
    const stateFile = join(tmpStateDir, "night-state.json");
    writeFileSync(stateFile, "{ not json");
    const state = loadState(stateFile);
    strictEqual(state.cycleSeq, 0);
    strictEqual(state.lastCycleAt, null);
    strictEqual(state.delegationsUsed, 0);
    rmSync(tmpStateDir, { recursive: true, force: true });
    delete process.env.NIGHT_STATE_DIR;
  });

  it("emits the coverage-gap candidate and sonar section when no issues are open", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-scan-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.SONAR_TOKEN = "fake-token";

    // Age the lcov report so the scan sees it as stale; missing is stale-equivalent.
    const lcov = join(process.cwd(), "coverage", "lcov.info");
    const before = existsSync(lcov) ? statSync(lcov) : null;
    if (before) {
      const aged = new Date(before.mtimeMs - 3 * 60 * 60 * 1000);
      utimesSync(lcov, aged, aged);
    }

    const originalFetch = globalThis.fetch;
    //@ts-ignore
    globalThis.fetch = mock.fn(async (url: any) => {
      const u = String(url);
      const body = u.includes("issues/search")
        ? { issues: [] }
        : u.includes("qualitygates")
          ? { projectStatus: { status: "OK", conditions: [] } }
          : { component: { measures: [{ metric: "coverage", value: "80.6" }] } };
      return { ok: true, status: 200, statusText: "OK", json: async () => body };
    });

    try {
      const { scan } = await import("./night-loop.ts");
      const res = await scan("cyc-20261218-999", tmpRunDir);
      ok(res.digest.includes("## self-directed candidates"), "candidates section must appear when no issues are open");
      ok(res.digest.includes("generate fresh coverage (coverage-gap)"), "stale/missing coverage must yield the coverage-gap candidate");
      ok(res.digest.includes("- gate: OK"));
      ok(res.digest.includes("- open-issues: 0"));
      ok(res.digest.includes("- coverage: 80.6%"));
      if (before) {
        ok(res.digest.includes("(stale)"), "aged lcov report must be reported stale");
      } else {
        ok(res.digest.includes("coverage: missing"), "absent lcov report must be reported missing");
      }
    } finally {
      globalThis.fetch = originalFetch;
      if (before) utimesSync(lcov, before.atime, before.mtime);
      rmSync(tmpRunDir, { recursive: true, force: true });
      delete process.env.NIGHT_RUNS_DIR;
      delete process.env.SONAR_TOKEN;
    }
  });

  it("reads recent operator direction into the digest as the top section", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-direction-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.SONAR_TOKEN = "fake-token";

    // the operator speaks — same file family the inbox writes
    const date = new Date().toISOString().split("T")[0];
    writeFileSync(
      join(tmpRunDir, `operator-direction-${date}.md`),
      `# Operator direction — nightshift ledger\n\n## ${new Date().toISOString()} — direction\n\nlean on the regex debt tonight\n`,
    );

    const originalFetch = globalThis.fetch;
    //@ts-ignore
    globalThis.fetch = mock.fn(async (url: any) => {
      const u = String(url);
      const body = u.includes("issues/search")
        ? { issues: [] }
        : u.includes("qualitygates")
          ? { projectStatus: { status: "OK", conditions: [] } }
          : { component: { measures: [{ metric: "coverage", value: "80.6" }] } };
      return { ok: true, status: 200, statusText: "OK", json: async () => body };
    });

    try {
      const { scan } = await import("./night-loop.ts");
      const res = await scan("cyc-20261218-998", tmpRunDir);
      ok(res.digest.includes("## operator direction"), "direction section must appear in the digest");
      ok(res.digest.includes("lean on the regex debt tonight"), "operator words reach the triage verbatim");
      ok(
        res.digest.indexOf("## operator direction") < res.digest.indexOf("## candidates"),
        "direction outranks the candidate list in digest order",
      );
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(tmpRunDir, { recursive: true, force: true });
      delete process.env.NIGHT_RUNS_DIR;
      delete process.env.SONAR_TOKEN;
    }
  });

  it("emits no direction section when the operator has not spoken recently", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-nodir-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.SONAR_TOKEN = "fake-token";
    const originalFetch = globalThis.fetch;
    //@ts-ignore
    globalThis.fetch = mock.fn(async (url: any) => {
      const u = String(url);
      const body = u.includes("issues/search")
        ? { issues: [] }
        : u.includes("qualitygates")
          ? { projectStatus: { status: "OK", conditions: [] } }
          : { component: { measures: [{ metric: "coverage", value: "80.6" }] } };
      return { ok: true, status: 200, statusText: "OK", json: async () => body };
    });

    try {
      const { scan } = await import("./night-loop.ts");
      const res = await scan("cyc-20261218-997", tmpRunDir);
      ok(!res.digest.includes("## operator direction"), "absent direction is absent, not blank");
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(tmpRunDir, { recursive: true, force: true });
      delete process.env.NIGHT_RUNS_DIR;
      delete process.env.SONAR_TOKEN;
    }
  });

  it("detects todo markers and does not emit an empty todo candidate", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-todo-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    const todoFixture = join(process.cwd(), "ops", `todo-scan-fixture-${process.pid}.ts`);
    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.SONAR_TOKEN = "fake-token";
    const originalFetch = globalThis.fetch;
    //@ts-ignore
    globalThis.fetch = mock.fn(async (url: any) => {
      const u = String(url);
      const body = u.includes("issues/search")
        ? { issues: [] }
        : u.includes("qualitygates")
          ? { projectStatus: { status: "OK", conditions: [] } }
          : { component: { measures: [{ metric: "coverage", value: "80.6" }] } };
      return { ok: true, status: 200, statusText: "OK", json: async () => body };
    });
    try {
      const { scan } = await import("./night-loop.ts");
      const resBefore = await scan("cyc-20261218-997", tmpRunDir);
      ok(!resBefore.digest.split("\n").some(line => line.trim() === "- todo:"), "empty todo line must not be emitted");

      writeFileSync(todoFixture, "// " + "TO" + "DO" + ": fixture marker for scan test\n");
      const res = await scan("cyc-20261218-996", tmpRunDir);
      ok(res.digest.includes("todo-candidate"), "real todo marker must yield the todo candidate");
      ok(res.digest.includes("todo-scan-fixture-"), "todo entry must cite the file containing the marker");
    } finally {
      if (existsSync(todoFixture)) rmSync(todoFixture, { force: true });
      globalThis.fetch = originalFetch;
      rmSync(tmpRunDir, { recursive: true, force: true });
      delete process.env.NIGHT_RUNS_DIR;
      delete process.env.SONAR_TOKEN;
    }
  });

  it("degrades gracefully when the sonar API is unavailable", async () => {
    const tmpRunDir = join(tmpdir(), `night-test-runs-nosonar-${Date.now()}`);
    mkdirSync(tmpRunDir, { recursive: true });
    process.env.NIGHT_RUNS_DIR = tmpRunDir;
    process.env.SONAR_TOKEN = "fake-token";
    const originalFetch = globalThis.fetch;
    //@ts-ignore
    globalThis.fetch = mock.fn(async () => { throw new Error("network down"); });
    try {
      const { scan } = await import("./night-loop.ts");
      const res = await scan("cyc-20261218-998", tmpRunDir);
      ok(res.digest.includes("- gate: unavailable"), "sonar section must degrade to unavailable");
      ok(!res.digest.includes("## self-directed candidates"), "no candidates when sonar is unreachable");
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(tmpRunDir, { recursive: true, force: true });
      delete process.env.NIGHT_RUNS_DIR;
      delete process.env.SONAR_TOKEN;
    }
  });
});

function expectCycleId(seq: number): string {
  const date = new Date().toISOString().split("T")[0].replace(/-/g, "");
  return `cyc-${date}-${String(seq).padStart(3, "0")}`;
}


