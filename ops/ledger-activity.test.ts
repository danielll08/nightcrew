import { strictEqual, ok } from "node:assert";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseNightshiftLog, readRecentActivity, readShiftStatus } from "./ledger-activity.ts";

const LOG = `# night shift — 2026-12-19

## Cycle cyc-20261219-230 — 2026-12-19T20:00:00.000Z
- gate: OK
- open-issues: 19
- triage: {"action": "delegate", "risk": "safe", "task": "Fix the regex in event-stream.ts:280", "reason": "small diff"}
- model: google:gemini-3.1-flash-lite
- delegation: spawned - cli exit 0, branch night/cyc-20261219-230, +1 commits vs main
- verification: passed
- merge: merged a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0

## Cycle cyc-20261219-231 — 2026-12-19T20:20:00.000Z
- gate: ERROR
- open-issues: 19
- triage: {"action": "delegate", "risk": "safe", "task": "Fix the regex in event-stream.ts:288", "reason": "small diff"}
- delegation: spawned - cli exit 0, branch night/cyc-20261219-231, +1 commits vs main
- verification: failed/exit 1
- merge: skipped: verification failed or no commits

## Cycle cyc-20261219-232 — 2026-12-19T20:40:00.000Z
- triage: {"action": "delegate", "risk": "safe", "task": "Fix remaining regex", "reason": "still there"}
delegation skipped: quota reached

## Cycle cyc-20261219-233 — 2026-12-19T21:00:00.000Z
- triage: {"action": "wait", "task": "", "reason": "nothing worth delegating"}

## Cycle cyc-20261219-234 — 2026-12-19T21:20:00.000Z
- triage: {"action": "delegate", "risk": "safe", "task": "Fix the flaky test", "reason": "cheap"}
- delegation: spawned - cli exit 1, branch none, +0 commits vs main

## Cycle cyc-20261219-235 — 2026-12-19T21:40:00.000Z
- triage: not json at all, the model drifted
- gate: OK

## this heading is not a cycle and must be ignored
`;

function mkRuns(): string {
  const dir = mkdtempSync(join(tmpdir(), "ledger-activity-test-"));
  return dir;
}

describe("parseNightshiftLog", () => {
  it("types each outcome variant correctly", () => {
    const entries = parseNightshiftLog(LOG);
    strictEqual(entries.length, 6);
    const byCycle = Object.fromEntries(entries.map((e) => [e.cycleId, e]));
    strictEqual(byCycle["cyc-20261219-230"].outcome, "merged");
    strictEqual(byCycle["cyc-20261219-230"].mergeSha, "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0");
    strictEqual(byCycle["cyc-20261219-230"].gate, "OK");
    strictEqual(byCycle["cyc-20261219-230"].triageTask, "Fix the regex in event-stream.ts:280");
    strictEqual(byCycle["cyc-20261219-231"].outcome, "refused");
    strictEqual(byCycle["cyc-20261219-232"].outcome, "quota-skipped");
    strictEqual(byCycle["cyc-20261219-233"].outcome, "idle-or-wait");
    strictEqual(byCycle["cyc-20261219-234"].outcome, "cli-failed");
    strictEqual(byCycle["cyc-20261219-234"].outcomeDetail, "worker cli exit 1");
  });

  it("keeps an entry whose triage line is unparseable — partial truth stands", () => {
    const entries = parseNightshiftLog(LOG);
    const drifted = entries.find((e) => e.cycleId === "cyc-20261219-235");
    ok(drifted, "entry exists");
    strictEqual(drifted.triageAction, undefined);
    strictEqual(drifted.gate, "OK");
  });

  it("parses an empty or headerless log to nothing, never throws", () => {
    deepStrictEqualArray(parseNightshiftLog(""), 0);
    deepStrictEqualArray(parseNightshiftLog("# just a title\nsome prose\n"), 0);
  });
});

function deepStrictEqualArray(arr: unknown[], len: number) {
  strictEqual(arr.length, len);
}

describe("readRecentActivity", () => {
  it("reads newest-first across logs and respects the limit", () => {
    const dir = mkRuns();
    writeFileSync(join(dir, "nightshift-2026-12-19.md"), LOG);
    writeFileSync(
      join(dir, "nightshift-2026-12-18.md"),
      "## Cycle cyc-20261218-100 — 2026-12-18T10:00:00.000Z\n- triage: {\"action\": \"wait\"}\n",
    );
    const act = readRecentActivity(dir, 3);
    strictEqual(act.length, 3);
    strictEqual(act[0].cycleId, "cyc-20261219-235");
    ok(act[0].at > act[1].at, "sorted newest first");
  });

  it("a missing runs directory yields an empty feed, not an error", () => {
    strictEqual(readRecentActivity(join(tmpdir(), "definitely-not-here-xyz"), 5).length, 0);
  });
});

describe("readShiftStatus", () => {
  it("running when the newest cycle is fresh", () => {
    const dir = mkRuns();
    const now = new Date();
    writeFileSync(
      join(dir, "nightshift-2026-12-20.md"),
      `## Cycle cyc-20261220-001 — ${new Date(now.getTime() - 5 * 60000).toISOString()}\n- triage: {"action": "wait"}\n`,
    );
    const st = readShiftStatus(dir, join(dir, ".omega-missing"), now);
    strictEqual(st.phase, "running");
  });

  it("completed when cycles stopped and a report exists inside the recent window", () => {
    const dir = mkRuns();
    const now = new Date("2026-12-20T02:00:00Z");
    writeFileSync(
      join(dir, "nightshift-2026-12-19.md"),
      "## Cycle cyc-20261219-271 — 2026-12-19T22:51:00.000Z\n- triage: {\"action\": \"wait\"}\n",
    );
    // the report carries YESTERDAY's UTC date — the shift ended at 23:05 UTC before midnight
    writeFileSync(join(dir, "morning-report-2026-12-19.md"), "# report\n");
    const st = readShiftStatus(dir, join(dir, ".omega-missing"), now);
    strictEqual(st.phase, "completed");
    strictEqual(st.reportToday, true);
  });

  it("quiet when nothing is fresh and no report is recent", () => {
    const dir = mkRuns();
    const now = new Date("2026-12-25T02:00:00Z");
    writeFileSync(
      join(dir, "nightshift-2026-12-19.md"),
      "## Cycle cyc-20261219-271 — 2026-12-19T22:51:00.000Z\n- triage: {\"action\": \"wait\"}\n",
    );
    const st = readShiftStatus(dir, join(dir, ".omega-missing"), now);
    strictEqual(st.phase, "quiet");
  });

  it("reads numbers from the state file when present, tolerates its absence", () => {
    const dir = mkRuns();
    const stateDir = join(dir, "state");
    mkdirSync(stateDir);
    writeFileSync(
      join(stateDir, "night-state.json"),
      JSON.stringify({ cycleSeq: 42, delegationsUsed: 7, shiftStartedAt: "2026-12-19T11:05:00.000Z" }),
    );
    const st = readShiftStatus(dir, stateDir, new Date("2026-12-25T00:00:00Z"));
    strictEqual(st.cycleSeq, 42);
    strictEqual(st.delegationsUsed, 7);
    strictEqual(st.shiftStartedAt, "2026-12-19T11:05:00.000Z");
  });
});
