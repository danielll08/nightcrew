import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  parseShiftLog, parseOrchestratorLog, mergeStreams, toJSONL, fromJSONL, runCli, EVENT_TYPES,
} from "./event-stream.ts";
import type { Event } from "./event-stream.ts";

const HERE = import.meta.dirname;

const SHIFT_FIXTURE = `## Cycle cyc-20261218-001 — 2026-12-18T04:00:00.000Z
- Cycle cyc-20261218-001 scan: 10 recent commits, crew: 5 files, ops: 7 files
## candidates
- todo: 
- coverage: 86% (stale)
- incomplete-seams: ops/a.ts, ops/b.ts
- stale-worktrees: 3
    ## self-directed candidates
- candidate: generate fresh coverage (coverage-gap)
## sonar
- gate: OK
- open-issues: 0
- coverage: 84.8%
## delegation memory
- cyc-20261217-999: merged — Fix thing
- git log: abc1234 fix: something | def5678 night-run: cycle cyc-20261218-001
- triage: {
  "action": "delegate",
  "risk": "safe",
  "task": "Fix thing",
  "reason": "Because."
}
- model: google:test-model
- delegation: spawned - cli exit 0, branch night/cyc-20261218-001, +1 commits vs main
- verification: passed
- cli tail: ok
- merge: merged abcdef1234567890

Built-with: Tirion

## Cycle cyc-20261218-002 — 2026-12-18T04:15:00.000Z
- Cycle cyc-20261218-002 scan: 0 recent commits, crew: 0 files, ops: 0 files
- triage: {"action":"delegate","risk":"safe","task":"Second task","reason":"Reason"}
- model: test:model-2 2026-12-18T04:20:00.000Z
- delegation: spawned - cli exit 0, branch night/cyc-20261218-002, +1 commits vs main
- verification: failed/exit 1
- merge: skipped: verification failed: npm test exit 1
delegation skipped: quota reached
`;

const ORCH_FIXTURE = `Cycle cyc-20261218-001 complete.
Orphan recovery: - recovery: found orphan night/cyc-20261218-003
- recovery: failed to merge night/cyc-20261218-003: oversized diff: 9 lines (limit 6)
- recovery: deleted merged orphan night/cyc-20261218-004
- recovery: successfully merged night/cyc-20261218-005
Cycle cyc-20261218-002 already completed.
Supervisor: worker crash detected, restarting worker
shift complete
garbage orchestration line
`;

const REFUSAL_FIXTURE = `Cycle cyc-20261218-173 complete.
- recovery: failed to merge night/cyc-20261218-174: oversized diff: 87 changed lines (limit 60)
Cycle cyc-20261218-174 complete.
- recovery: failed to merge night/cyc-20261218-174: oversized diff: 87 changed lines (limit 60)
Cycle cyc-20261218-175 complete.
- recovery: failed to merge night/cyc-20261218-174: oversized diff: 87 changed lines (limit 60)
- recovery: failed to merge night/cyc-20261218-179: oversized diff: 12 changed lines (limit 6)
`;
const SUPERVISOR_FIXTURE = [
  "2026-12-18T04:05:14.000Z [SUPERVISOR] launching night-loop (attempt 1)",
  "[SUPERVISOR] start pid=4242",
  "2026-12-18T04:27:40.000Z [SUPERVISOR] night-loop exited rc=143",
  "2026-12-18T04:27:55.000Z [SUPERVISOR] launching night-loop (attempt 2)",
  "2026-12-18T05:15:41.000Z [SUPERVISOR] night-loop exited rc=143",
  "2026-12-18T05:15:56.000Z [SUPERVISOR] launching night-loop (attempt 3)",
  "[SUPERVISOR] crash detected, supervisor restarting",
  "2026-12-18T05:47:36.000Z [SUPERVISOR] launching night-loop (attempt 4)",
  "2026-12-18T05:56:27.000Z [SUPERVISOR] night-loop exited rc=137",
  "2026-12-18T05:56:42.000Z [SUPERVISOR] launching night-loop (attempt 5)",
  "2026-12-18T09:13:24.000Z [SUPERVISOR] launching night-loop (attempt 6)",
  "2026-12-18T10:57:54.000Z [SUPERVISOR] launching night-loop (attempt 7)",
  "2026-12-18T11:00:00.000Z [SUPERVISOR] night-loop exited rc=0",
  "2026-12-18T11:00:05.000Z [SUPERVISOR] clean exit",
  "2026-12-18T11:00:06.000Z worker crashed during cleanup",
  "2026-12-18T11:00:07.000Z supervisor restarting night-loop",
].join("\n");

function lineOf(text: string, needle: string): number {
  const idx = text.split("\n").findIndex((l) => l.includes(needle));
  assert.ok(idx >= 0, `needle not found: ${needle}`);
  return idx + 1;
}

function rec(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object", "expected object");
  return value as Record<string, unknown>;
}

function candidatesOf(ev: Event | undefined): Record<string, unknown> {
  assert.ok(ev);
  return rec(ev.candidates);
}

function sonarOf(ev: Event | undefined): Record<string, unknown> {
  assert.ok(ev);
  return rec(ev.sonar);
}

function byType(events: Event[], type: string): Event[] {
  return events.filter((e) => e.type === type);
}
test("parseShiftLog parses fixture events with schema, timestamps, and details", () => {
  const events = parseShiftLog(SHIFT_FIXTURE, { file: "fixture.md" });
  assert.ok(events.length > 20);
  for (const ev of events) {
    assert.equal(typeof ev.t, "string");
    assert.ok(!Number.isNaN(Date.parse(ev.t as string)), `invalid t on ${ev.type}`);
    assert.equal(typeof ev.type, "string");
    assert.equal(typeof ev.detail, "string");
    assert.equal(ev.source.file, "fixture.md");
    assert.ok(Number.isInteger(ev.source.line) && ev.source.line >= 1);
  }
  assert.equal(byType(events, "unparsed").length, 0);
  const starts = byType(events, "cycle-start");
  assert.equal(starts.length, 2);
  assert.equal(starts[0].cycleId, "cyc-20261218-001");
  assert.equal(starts[0].t, "2026-12-18T04:00:00.000Z");
  assert.equal(starts[0].source.line, lineOf(SHIFT_FIXTURE, "## Cycle cyc-20261218-001"));
  assert.equal(starts[1].t, "2026-12-18T04:15:00.000Z");

  const scan = events.find((e) => e.type === "scan" && e.cycleId === "cyc-20261218-001");
  assert.ok(scan);
  assert.equal(scan.recentCommits, 10);
  assert.equal(scan.crewFiles, 5);
  assert.equal(scan.opsFiles, 7);
  const cands = candidatesOf(scan);
  assert.deepEqual(cands.incompleteSeams, ["ops/a.ts", "ops/b.ts"]);
  assert.equal(cands.staleWorktrees, 3);
  assert.deepEqual(cands.selfDirected, ["generate fresh coverage (coverage-gap)"]);
  const sonar = sonarOf(scan);
  assert.equal(sonar.gate, "OK");
  assert.equal(sonar.openIssues, 0);
  assert.equal(sonar.coverage, "84.8%");

  const mem = events.find((e) => e.type === "memory-read");
  assert.ok(mem);
  assert.equal(mem.cycleId, "cyc-20261218-001");
  assert.equal(mem.targetCycleId, "cyc-20261217-999");
  assert.equal(mem.outcome, "merged");
  assert.equal(mem.task, "Fix thing");

  const commits = byType(events, "commit");
  assert.equal(commits.length, 2);
  assert.equal(commits[0].hash, "abc1234");
  assert.equal(commits[0].subject, "fix: something");
  assert.equal(commits[1].hash, "def5678");
  assert.match(String(commits[1].detail), /def5678: night-run: cycle/);

  const triage = events.find((e) => e.type === "triage-decision");
  assert.ok(triage);
  assert.equal(triage.action, "delegate");
  assert.equal(triage.risk, "safe");
  assert.equal(triage.task, "Fix thing");
  assert.equal(triage.reason, "Because.");
  assert.equal(triage.cycleId, "cyc-20261218-001");
  assert.equal(triage.source.line, lineOf(SHIFT_FIXTURE, "- triage: {"));
  assert.equal(triage.t, "2026-12-18T04:00:00.000Z");

  const model = events.find((e) => e.type === "model-selected" && e.cycleId === "cyc-20261218-002");
  assert.ok(model);
  assert.equal(model.model, "test:model-2");
  assert.equal(model.t, "2026-12-18T04:20:00.000Z", "inline ISO overrides cycle header time");
  const spawned = events.filter((e) => e.type === "delegation" && e.phase === "spawned");
  assert.equal(spawned.length, 2);
  assert.equal(spawned[0].exitCode, 0);
  assert.equal(spawned[0].branch, "night/cyc-20261218-001");
  assert.equal(spawned[0].commits, 1);
  const skipped = events.find((e) => e.type === "delegation" && e.phase === "skipped");
  assert.ok(skipped);
  assert.equal(skipped.reason, "quota reached");

  const verifies = byType(events, "verify");
  assert.equal(verifies[0].verdict, "pass");
  assert.equal(verifies[1].verdict, "fail");
  assert.equal(verifies[1].exitCode, 1);
  assert.equal(byType(events, "cli-tail").length, 1);
  const ok = events.find((e) => e.type === "merge-ok");
  assert.ok(ok);
  assert.equal(ok.commit, "abcdef1234567890");
  const refused = events.find((e) => e.type === "merge-refused");
  assert.ok(refused);
  assert.match(String(refused.reason), /verification failed/);

  const writes = byType(events, "memory-write");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].outcome, "merged");
  assert.equal(writes[0].task, "Fix thing");
  assert.equal(writes[1].outcome, "verification-failed");
  assert.equal(writes[1].task, "Second task");
});

test("parseShiftLog handles a standalone scan artifact and fallbackTime", () => {
  const text = [
    "Cycle cyc-20261218-192 scan: 10 recent commits, crew: 2 files, ops: 1 files",
    "## candidates",
    "- todo: address stale issues",
    "- coverage: 84.8%",
    "- incomplete-seams:",
    "- stale-worktrees: many",
    "- custom: value",
    "- candidate: generate fresh coverage (coverage-gap)",
    "- candidate: address oldest todo (todo-candidate)",
    "- candidate: ",
    "## sonar",
    "- gate: OK",
    "- open-issues: 3 top:",
    "- [major] nested issue",
    "- custom: value",
    "## delegation memory",
    "- cyc-1: merged — T",
    "- cyc-2: failed",
    "not a memory line",
  ].join("\n");
  const events = parseShiftLog(text, { file: "scan.txt" });
  assert.equal(events.find((e) => e.type === "scan")?.t, null);
  assert.equal(events.find((e) => e.type === "memory-read")?.t, null);
  const scan = events.find((e) => e.type === "scan");
  assert.ok(scan);
  assert.equal(scan.cycleId, "cyc-20261218-192");
  assert.equal(scan.recentCommits, 10);
  assert.equal(scan.crewFiles, 2);
  assert.equal(scan.opsFiles, 1);
  const sonar = sonarOf(scan);
  assert.equal(sonar.gate, "OK");
  assert.equal(sonar.openIssues, 3);
  assert.equal(sonar.openIssuesNote, undefined);
  assert.deepEqual(sonar.issues, ["[major] nested issue"]);
  const anchored = parseShiftLog(text, { file: "scan.txt", fallbackTime: "2026-12-18T13:10:42.258Z" });
  assert.ok(anchored.every((e) => e.t === "2026-12-18T13:10:42.258Z"));
});
test("parsers are defensive on empty, non-string, and garbage input", () => {
  assert.deepEqual(parseShiftLog(""), []);
  assert.deepEqual(parseShiftLog("", { file: "empty.md" }), []);
  assert.deepEqual(parseShiftLog(null), []);
  assert.deepEqual(parseShiftLog(undefined), []);
  assert.deepEqual(parseShiftLog(42), []);
  assert.deepEqual(parseOrchestratorLog(""), []);
  assert.deepEqual(parseOrchestratorLog(null), []);
  assert.deepEqual(fromJSONL(""), []);

  const garbage = "lorem ipsum dolor\n!!!\n## unrelated heading\n{{{\n- unknown: thing\n";
  const ev = parseShiftLog(garbage, { file: "garbage.md" });
  assert.equal(ev.length, 5);
  assert.ok(ev.every((e) => e.type === "unparsed" && e.t === null));
  assert.deepEqual(ev.map((e) => e.source.line), [1, 2, 3, 4, 5]);
  const oev = parseOrchestratorLog("nonsense line\n***\n", { file: "g.txt" });
  assert.equal(oev.length, 2);
  assert.ok(oev.every((e) => e.type === "unparsed" && e.source.file === "g.txt"));
});

test("malformed triage JSON becomes unparsed without swallowing later events", () => {
  const md = [
    "## Cycle cyc-20260101-001 — 2026-01-01T00:00:00Z",
    "- triage: {\"action\": \"delegate\", \"task\": \"x\"",
    "- model: test:m",
    "- verification: weird",
    "- merge: strange",
    "- delegation:",
  ].join("\n");
  const events = parseShiftLog(md, { file: "bad.md" });
  const unparsed = byType(events, "unparsed");
  assert.equal(unparsed.length, 2);
  assert.equal(unparsed[0].source.line, 2);
  assert.match(String(unparsed[0].reason), /triage/);
  assert.equal(unparsed[1].source.line, 6);
  assert.equal(events.find((e) => e.type === "model-selected")?.model, "test:m");
  assert.equal(events.find((e) => e.type === "verify")?.verdict, "unknown");
  assert.equal(events.find((e) => e.type === "merge-refused")?.detail, "Merge refused: strange");
});

test("parseOrchestratorLog extracts supervisor, completion, and recovery events", () => {
  const events = parseOrchestratorLog(ORCH_FIXTURE, { file: "orch.log" });
  assert.equal(byType(events, "unparsed").length, 1);
  const complete = byType(events, "cycle-complete");
  assert.equal(complete.length, 2);
  assert.equal(complete[0].cycleId, "cyc-20261218-001");
  assert.equal(complete[0].alreadyCompleted, false);
  assert.equal(complete[1].cycleId, "cyc-20261218-002");
  assert.equal(complete[1].alreadyCompleted, true);

  const found = events.find((e) => e.type === "orphan-found");
  assert.ok(found);
  assert.equal(found.cycleId, "cyc-20261218-003");
  assert.equal(found.observedCycleId, "cyc-20261218-001");
  assert.equal(found.source.line, 2);
  const refused = events.find((e) => e.type === "orphan-refused");
  assert.ok(refused);
  assert.equal(refused.cycleId, "cyc-20261218-003");
  assert.match(String(refused.reason), /^oversized diff/);
  assert.equal(refused.source.line, 3);
  const merged = byType(events, "orphan-merged");
  assert.equal(merged.length, 2);
  assert.equal(merged[0].cycleId, "cyc-20261218-004");
  assert.equal(merged[0].cleanup, "deleted-merged-orphan");
  assert.equal(merged[1].cycleId, "cyc-20261218-005");
  assert.equal(merged[1].source.line, 5);

  const crash = events.find((e) => e.type === "crash");
  const restart = events.find((e) => e.type === "restart");
  assert.ok(crash);
  assert.ok(restart);
  assert.equal(crash.source.line, 7);
  assert.equal(restart.source.line, 7);
  assert.match(String(crash.detail), /crash detected/);
  assert.match(String(restart.detail), /restarting worker/);
  assert.equal(events.find((e) => e.type === "shift-complete")?.source.line, 8);
  assert.equal(events.at(-1)?.type, "unparsed");
  assert.ok(events.filter((e) => e.type !== "unparsed").every((e) => e.t === null));

  const anchored = parseOrchestratorLog(ORCH_FIXTURE, { fallbackTime: "2026-12-18T04:00:00Z" });
  assert.ok(anchored.every((e) => e.t === "2026-12-18T04:00:00.000Z"));
  assert.deepEqual(parseOrchestratorLog(null), []);
});

test("orphan-refusal sequence: 3 consecutive refusals for cyc-20261218-174 extracted", () => {
  const events = parseOrchestratorLog(REFUSAL_FIXTURE, { file: "night-loop.out.md" });
  assert.equal(byType(events, "unparsed").length, 0);
  assert.equal(byType(events, "cycle-complete").length, 3);
  assert.equal(byType(events, "orphan-found").length, 2, "one orphan-found per distinct branch");
  const refusals = events.filter((e) => e.type === "orphan-refused" && e.cycleId === "cyc-20261218-174");
  assert.equal(refusals.length, 3);
  assert.deepEqual(refusals.map((e) => e.source.line), [
    lineOf(REFUSAL_FIXTURE, "- recovery: failed to merge night/cyc-20261218-174: oversized diff: 87 changed lines (limit 60)"),
    lineOf(REFUSAL_FIXTURE, "Cycle cyc-20261218-174 complete.") + 1,
    lineOf(REFUSAL_FIXTURE, "Cycle cyc-20261218-175 complete.") + 1,
  ]);
  assert.deepEqual(refusals.map((e) => e.observedCycleId), [
    "cyc-20261218-173", "cyc-20261218-174", "cyc-20261218-175",
  ]);
  assert.ok(refusals.every((e) => /oversized diff: 87 changed lines \(limit 60\)/.test(String(e.detail))));
  const other = events.find((e) => e.type === "orphan-refused" && e.cycleId === "cyc-20261218-179");
  assert.ok(other);
  assert.equal(other.source.line, lineOf(REFUSAL_FIXTURE, "cyc-20261218-179"));
  assert.equal(other.observedCycleId, "cyc-20261218-175");
});
test("golden truth: supervisor crash/restart extraction and critical counts do not regress", () => {
  const supervisor = parseOrchestratorLog(SUPERVISOR_FIXTURE, { file: "supervisor.md" });
  assert.equal(byType(supervisor, "unparsed").length, 0);
  const crashes = byType(supervisor, "crash");
  assert.equal(crashes.length, 4);
  assert.deepEqual(crashes.slice(0, 3).map((e) => e.t), [
    "2026-12-18T04:27:40.000Z", "2026-12-18T05:15:41.000Z", "2026-12-18T05:56:27.000Z",
  ]);
  assert.deepEqual(crashes.slice(0, 3).map((e) => e.detail), [
    "night-loop exited rc=143 (SIGTERM)",
    "night-loop exited rc=143 (SIGTERM)",
    "night-loop exited rc=137 (SIGKILL)",
  ]);
  assert.deepEqual(crashes.slice(0, 3).map((e) => e.exitCode), [143, 143, 137]);
  assert.equal(crashes[3].t, "2026-12-18T11:00:06.000Z");
  const restarts = byType(supervisor, "restart");
  assert.equal(restarts.length, 8, "supervisor launches plus generic restart line");
  const goldenWindow = restarts.filter((e) => typeof e.t === "string" && e.t >= "2026-12-18T04:05:14.000Z" && e.t <= "2026-12-18T10:57:54.000Z");
  assert.equal(goldenWindow.length, 7);
  assert.deepEqual(goldenWindow.map((e) => e.t), [
    "2026-12-18T04:05:14.000Z", "2026-12-18T04:27:55.000Z", "2026-12-18T05:15:56.000Z",
    "2026-12-18T05:47:36.000Z", "2026-12-18T05:56:42.000Z", "2026-12-18T09:13:24.000Z",
    "2026-12-18T10:57:54.000Z",
  ]);
  assert.ok(goldenWindow.slice(0, 6).every((e) => /^supervisor launching night-loop \(attempt \d+\)$/.test(String(e.detail))));
  assert.equal(supervisor.filter((e) => e.type === "shift-complete").length, 1);
  assert.equal(supervisor.find((e) => e.type === "shift-complete")?.detail, "supervisor clean exit — shift complete");

  const merged = mergeStreams(
    parseShiftLog(SHIFT_FIXTURE, { file: "shift.md" }),
    parseOrchestratorLog(ORCH_FIXTURE, { file: "orch.log" }),
    parseOrchestratorLog(SUPERVISOR_FIXTURE, { file: "supervisor.md" }),
  );
  assert.equal(byType(merged, "crash").length, 5);
  assert.equal(byType(merged, "orphan-found").length, 3);
  assert.equal(byType(merged, "orphan-merged").length, 2);
  assert.equal(byType(merged, "orphan-refused").length, 1);
  assert.equal(byType(merged, "merge-ok").length, 1);
  assert.equal(byType(merged, "cycle-complete").length, 2);
  const keys = new Set<string>();
  for (const e of merged) {
    const key = `${e.type}|${String(e.t)}|${e.detail}`;
    assert.ok(!keys.has(key), `duplicate event: ${key}`);
    keys.add(key);
  }
});
test("mergeStreams sorts chronologically, hydrates missing times, and dedupes across streams", () => {
  const shift = parseShiftLog(SHIFT_FIXTURE, { file: "shift.md" });
  const orchText = "Cycle cyc-20261218-001 complete.\nOrphan recovery: - recovery: failed to merge night/cyc-20261218-001: too big\n";
  const orch = parseOrchestratorLog(orchText, { file: "orch.log" });
  const merged = mergeStreams(shift, orch);
  assert.ok(merged.every((e) => typeof e.t === "string"));
  for (let i = 1; i < merged.length; i++) {
    assert.ok(Date.parse(String(merged[i - 1].t)) <= Date.parse(String(merged[i].t)), "merged stream must be sorted");
  }
  const complete = merged.find((e) => e.type === "cycle-complete");
  assert.ok(complete);
  assert.equal(complete.t, "2026-12-18T04:00:00.000Z", "missing time borrows cycle start");
  assert.equal(orch[0].t, null, "input events are not mutated");
  const refused = merged.find((e) => e.type === "orphan-refused");
  assert.ok(refused);
  assert.equal(refused.t, "2026-12-18T04:00:00.000Z");

  assert.equal(mergeStreams(shift, shift).length, shift.length, "cross-stream duplicates removed");
  const twice = parseShiftLog("## candidates\n- todo: x\n");
  assert.equal(twice.length, 0);
  const twoMem = parseShiftLog("- Cycle cyc-1 scan: 1 recent commits\n## delegation memory\n- cyc-0: merged — T\n- cyc-0: merged — T\n");
  assert.equal(mergeStreams(twoMem).filter((e) => e.type === "memory-read").length, 2, "same-stream repeated observations preserved");
  assert.deepEqual(mergeStreams(null, {}, []), []);
  const wrapped = mergeStreams({ events: shift });
  assert.equal(wrapped.length, shift.length);

  const untimed = parseOrchestratorLog("Cycle cyc-x complete.\n- recovery: failed to merge night/cyc-x: nope\n");
  const withObserved = mergeStreams(untimed);
  assert.ok(withObserved.every((e) => e.t === null));

  const bad = [
    null,
    { type: "scan", t: null, detail: "no source", cycleId: "cyc-1" },
    { type: "scan", t: "not-a-date", detail: "bad t", source: { file: "f", line: 2 } },
    { type: "scan", t: null, detail: "observed", observedCycleId: "cyc-1", source: { file: "f", line: 3 } },
    { t: "2026-01-01T00:00:00Z", detail: "no type" },
  ];
  const hydrated = mergeStreams([
    { type: "cycle-start", t: "2026-01-01T00:00:00Z", detail: "start", cycleId: "cyc-1", source: { file: "a", line: 1 } },
    ...bad,
  ]);
  assert.equal(hydrated.length, 4);
  const noSource = hydrated.find((e) => e.detail === "no source");
  assert.ok(noSource);
  assert.equal(noSource.t, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(noSource.source, { file: "unknown", line: 0 });
  const badT = hydrated.find((e) => e.detail === "bad t");
  assert.equal(badT?.t, null);
  const observed = hydrated.find((e) => e.detail === "observed");
  assert.equal(observed?.t, "2026-01-01T00:00:00.000Z");
});
test("toJSONL and fromJSONL round-trip events and flag corrupt lines", () => {
  const events = parseShiftLog(SHIFT_FIXTURE, { file: "shift.md" });
  const jsonl = toJSONL(events);
  assert.ok(jsonl.endsWith("\n"));
  const lines = jsonl.trimEnd().split("\n");
  assert.equal(lines.length, events.length);
  for (const line of lines) assert.equal(typeof JSON.parse(line).type, "string");
  assert.deepEqual(fromJSONL(jsonl), events);
  assert.equal(toJSONL([]), "");
  assert.equal(toJSONL(null), "");
  assert.equal(toJSONL([null, 3, {}, { type: "scan", t: null, detail: "x", source: { file: "f", line: 1 } }]).trim().split("\n").length, 1);

  const mixed = '{bad json\n{"type":"scan","t":null,"detail":"ok","source":{"file":"f","line":2}}\n[1,2]\n\n42\n';
  const parsed = fromJSONL(mixed, { file: "in.jsonl" });
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].type, "unparsed");
  assert.equal(parsed[0].source.line, 1);
  assert.equal(parsed[0].source.file, "in.jsonl");
  assert.equal(parsed[1].type, "scan");
  assert.equal(parsed[1].detail, "ok");
  assert.equal(parsed[2].type, "unparsed");
  assert.equal(parsed[2].source.line, 3);
  assert.equal(parsed[3].type, "unparsed");
  assert.equal(parsed[3].source.line, 5);
  assert.deepEqual(fromJSONL(null), []);
  const noT = fromJSONL('{"type":"scan","detail":"d"}\n');
  assert.equal(noT[0].t, null);
  assert.deepEqual(noT[0].source, { file: "events.jsonl", line: 1 });
});
test("CLI writes merged events.jsonl and handles options, errors, and help", () => {
  const dir = mkdtempSync(join(tmpdir(), "event-stream-"));
  try {
    const shiftPath = join(dir, "shift.md");
    const orchPath = join(dir, "orch.log");
    writeFileSync(shiftPath, SHIFT_FIXTURE, "utf8");
    writeFileSync(orchPath, ORCH_FIXTURE, "utf8");

    assert.equal(runCli([], dir), 1);
    assert.equal(runCli(["--help"], dir), 0);
    assert.equal(runCli(["-h"], dir), 0);
    assert.equal(runCli(["--bogus"], dir), 1);
    assert.equal(runCli([join(dir, "missing.md")], dir), 1);

    assert.equal(runCli([shiftPath, orchPath], dir), 0);
    const outPath = join(dir, "events.jsonl");
    assert.ok(existsSync(outPath));
    const events = fromJSONL(readFileSync(outPath, "utf8"));
    const expected = mergeStreams(
      parseShiftLog(SHIFT_FIXTURE, { file: "shift.md" }),
      parseOrchestratorLog(ORCH_FIXTURE, { file: "orch.log" }),
    );
    assert.equal(events.length, expected.length);
    for (const ev of events) assert.ok(EVENT_TYPES.includes(ev.type), `unknown type ${ev.type}`);
    assert.ok(events.some((e) => e.type === "cycle-start" && e.cycleId === "cyc-20261218-001"));
    assert.ok(events.some((e) => e.type === "cycle-complete" && e.cycleId === "cyc-20261218-001"));
    assert.ok(events.some((e) => e.type === "orphan-refused" && e.cycleId === "cyc-20261218-003"));
    assert.ok(events.some((e) => e.type === "crash"));
    assert.equal(events.find((e) => e.type === "cycle-start")?.source.file, "shift.md");
    assert.equal(events.find((e) => e.type === "orphan-found")?.source.file, "orch.log");
    for (let i = 1; i < events.length; i++) {
      if (events[i - 1].t && events[i].t) assert.ok(Date.parse(String(events[i - 1].t)) <= Date.parse(String(events[i].t)));
    }

    const customOut = join(dir, "custom.jsonl");
    assert.equal(runCli([shiftPath, "--out", customOut], dir), 0);
    const shiftOnly = fromJSONL(readFileSync(customOut, "utf8"));
    assert.ok(shiftOnly.every((e) => e.source.file === "shift.md"));
    assert.ok(shiftOnly.every((e) => e.type !== "cycle-complete"));

    assert.equal(runCli([shiftPath, `--out=${join(dir, "eq.jsonl")}`], dir), 0);
    assert.ok(existsSync(join(dir, "eq.jsonl")));
    assert.equal(runCli([shiftPath, "-o", join(dir, "short.jsonl")], dir), 0);
    assert.ok(existsSync(join(dir, "short.jsonl")));
    assert.equal(runCli([shiftPath, "--out"], dir), 0);
    assert.equal(runCli(null, dir), 1);
    assert.equal(runCli(42, dir), 1);
    assert.equal(runCli(["", "--out", join(dir, "emptyarg.jsonl"), shiftPath], dir), 0);

    const spawned = spawnSync(process.execPath, [join(HERE, "event-stream.ts"), shiftPath, orchPath], {
      cwd: dir, encoding: "utf8",
    });
    assert.equal(spawned.status, 0, spawned.stderr);
    assert.equal(spawned.stderr, "");
    assert.ok(existsSync(outPath));
    assert.equal(fromJSONL(readFileSync(outPath, "utf8")).length, expected.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("edge branches: empty payloads, alternate line shapes, and malformed input never throw", () => {
  const md = [
    "## Cycle cyc-1",
    "- Cycle cyc-1 scan:",
    "- Cycle cyc-1 scan: 2 recent commits",
    "## candidates",
    "- not a candidate",
    "- candidate: ",
    "- stale-worktrees: 4",
    "- incomplete-seams:",
    "## sonar",
    "- not sonar",
    "- open-issues: 2 please look",
    "- open-issues: many",
    "- custom: x",
    "## delegation memory",
    "- cyc-2: merged",
    "- not memory",
    "- git log: none",
    "- git log: No git output",
    "- git log: deadbeef | not-a-hash token",
    "- triage: not json",
    "- triage: [1, 2]",
    "- triage: {\"decision\": \"skip\", \"reason\": \"nope\"}",
    "- triage: {\"action\": \"delegate\", \"reason\": \"escaped \\\"quote\\\"\"}",
    "- model:   ",
    "- model: only:model",
    "- delegation:",
    "- delegation: spawned",
    "- delegation: waiting",
    "delegation postponed",
    "- verification:",
    "- verification: pass exit -1",
    "- merge: ok",
    "- merge: conflict",
    "- cli tail:",
    "    ## delegation memory",
    "- cyc-3: merged — Task",
  ].join("\n");
  const events = parseShiftLog(md, { file: "edge.md" });
  assert.equal(events.filter((e) => e.type === "scan").length, 2);
  const reads = byType(events, "memory-read");
  assert.equal(reads.length, 2);
  assert.equal(reads[1].task, "Task");
  assert.equal(events.find((e) => e.type === "model-selected")?.model, "only:model");
  assert.equal(events.find((e) => e.detail === "CLI tail: (empty)")?.type, "cli-tail");
  assert.equal(byType(events, "merge-ok").length, 1);
  assert.equal(byType(events, "merge-refused").length, 1);
  const spawnedMin = events.find((e) => e.type === "delegation" && e.detail === "Delegation spawned");
  assert.ok(spawnedMin);
  assert.equal(spawnedMin.exitCode, null);
  assert.equal(events.find((e) => e.type === "delegation" && e.phase === "other")?.phase, "other");
  assert.equal(events.find((e) => e.type === "delegation" && e.phase === "postponed")?.reason, undefined);
  const triages = byType(events, "triage-decision");
  assert.ok(triages.some((e) => e.action === "skip" && e.reason === "nope"));
  assert.ok(triages.some((e) => e.action === "delegate" && e.reason === "escaped \"quote\""));
  assert.ok(byType(events, "unparsed").some((e) => /invalid git log token/.test(String(e.reason))));
  assert.ok(events.some((e) => e.type === "verify" && e.verdict === "pass" && e.exitCode === -1));
  const sonarEv = events.filter((e) => e.type === "scan" && e.cycleId === "cyc-1").at(-1);
  const sonar = sonarOf(sonarEv);
  assert.equal(sonar.openIssues, "many");
  assert.equal(sonar.openIssuesNote, "many");
  const implicit = parseShiftLog("## Cycle cyc-9\n## candidates\n- todo: x\n## sonar\n- gate: OK\n");
  assert.equal(implicit.length, 1);
  assert.equal(implicit[0].type, "cycle-start");
});
test("orchestrator edge branches and supervisor variants", () => {
  const text = [
    "Orphan recovery:",
    "- recovery:",
    "- recovery: failed to merge night/cyc-10",
    "- recovery: refused to merge night/cyc-11: nope",
    "- recovery: skipped night/cyc-12: later",
    "- recovery: aborted to merge night/cyc-13: stop",
    "- recovery: deleted merged orphan night/cyc-14",
    "- recovery: deleted merged orphan night/cyc-14",
    "- recovery: successfully merged night/cyc-15",
    "- recovery: merged night/cyc-15",
    "- recovery: found orphan night/cyc-16",
    "- recovery: found orphan night/cyc-16",
    "- recovery: something orphan",
    "- recovery: plain text",
    "Cycle cyc-20 completed",
    "Cycle cyc-21 complete.",
    "Cycle cyc-22 already completed.",
    "shift complete.",
    "2026-01-01T00:00:00Z [SUPERVISOR] night-loop exited rc=0",
    "2026-01-01T00:00:01Z [SUPERVISOR] night-loop exited rc=255",
    "2026-01-01T00:00:02Z [SUPERVISOR] night-loop exited rc=130",
    "2026-01-01T00:00:03Z [SUPERVISOR] launching night-loop (attempt 9)",
    "[SUPERVISOR] start pid=1",
    "[SUPERVISOR] crash detected",
    "[SUPERVISOR] clean exit",
    "worker cyc-30 crashed and restarting",
    "worker died",
    "orphan recovery: found orphan night/cyc-40",
    "orphan: found orphan night/cyc-41",
    "orphan:",
    "garbage after cycle cyc-50",
  ].join("\n");
  const events = parseOrchestratorLog(text, { file: "edge.log" });
  assert.equal(byType(events, "orphan-refused").length, 4);
  assert.equal(byType(events, "orphan-found").filter((e) => e.cycleId === "cyc-40").length, 1);
  assert.equal(byType(events, "orphan-merged").length, 2);
  assert.equal(byType(events, "cycle-complete").length, 3);
  assert.equal(byType(events, "shift-complete").length, 2);
  assert.equal(byType(events, "crash").length, 4);
  assert.equal(byType(events, "restart").length, 2);
  const unknownSig = events.find((e) => e.type === "crash" && e.exitCode === 255);
  assert.ok(unknownSig);
  assert.equal(unknownSig.signal, undefined);
  assert.equal(events.find((e) => e.type === "crash" && e.exitCode === 130)?.signal, "SIGINT");
  const unparsed = byType(events, "unparsed");
  assert.equal(unparsed.length, 2);
  assert.equal(unparsed[0].reason, "unrecognized recovery line");
  assert.equal(unparsed[1].cycleId, "cyc-21");
  const lastComplete = events.filter((e) => e.type === "shift-complete").at(-1);
  assert.equal(lastComplete?.cycleId, "cyc-21");
  assert.deepEqual(parseShiftLog("## sonar\n- [major] orphan issue\n"), []);
});
test("delegation outcomes, memory-write dedupe, pending triage flush, and options", () => {
  const outcomes = parseShiftLog([
    "## Cycle cyc-1",
    "- delegation: spawned - cli exit 1",
    "- merge: merged abcdef1",
    "## Cycle cyc-2",
    "- delegation: spawned - cli exit 0",
    "- verification: passed",
    "- merge: skipped",
    "## Cycle cyc-3",
    "- delegation: spawned - cli exit 0, +0 commits vs main",
    "- verification: passed",
    "- merge: skipped",
    "## Cycle cyc-4",
    "- delegation: spawned - cli exit 0, +2 commits vs main",
    "- verification: passed",
    "- merge: skipped",
    "## Cycle cyc-5",
    "- triage: {\"action\": \"delegate\"}",
    "- delegation: spawned - cli exit 0, branch night/cyc-5, +1 commits vs main",
    "- verification: passed",
    "- merge: merged abcdef2",
    "- merge: merged abcdef2",
    "## Cycle cyc-6",
    "- merge: merged abcdef3",
  ].join("\n"));
  const writes = byType(outcomes, "memory-write");
  assert.deepEqual(writes.map((e) => e.outcome), [
    "cli-failed", "no-commits", "no-commits", "verification-failed", "merged",
  ]);
  assert.equal(writes.find((e) => e.cycleId === "cyc-5")?.detail, "Delegation memory write: cyc-5: merged");
  assert.equal(writes.some((e) => e.cycleId === "cyc-6"), false);
  const spaced = parseShiftLog("## Cycle cyc-7\n- triage: {\n  \"action\": \"delegate\"\n}\n- model: x\n");
  assert.equal(spaced.find((e) => e.type === "triage-decision")?.action, "delegate");
  const eofTriage = parseShiftLog("- triage: {\n  \"action\": \"delegate\"\n", { file: "eof.md" });
  assert.equal(eofTriage.length, 1);
  assert.equal(eofTriage[0].type, "unparsed");
  const headerless = parseShiftLog("- model: m1\n- cli tail: done\n", { file: "n.md", t: "2026-01-02T03:04:05Z" });
  assert.ok(headerless.every((e) => e.t === "2026-01-02T03:04:05.000Z"));
  assert.equal(parseOrchestratorLog("garbage\n", undefined).length, 1);
  const badOptions = parseShiftLog("\"x\"", { file: 42 as unknown as string, fallbackTime: "bad" });
  assert.equal(badOptions[0].source.file, "shiftlog.md");
  assert.equal(badOptions[0].t, null);
});

