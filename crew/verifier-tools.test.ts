import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  createInMemoryHandoffStore,
  HANDOFF_SCHEMA_VERSION,
} from "./handoff-contract.ts";
import type { CrewHandoffStore } from "./handoff-contract.ts";
import { createVerifierTools } from "./verifier-tools.ts";
import type { SpawnImpl, SpawnOptions, SpawnResult } from "./night-crew.ts";

const CYCLE_ID = "cyc-20251220-001";
const OTHER_CYCLE_ID = "cyc-20251220-002";
const BASE_SHA = "a".repeat(40);
const CANDIDATE_SHA = "b".repeat(40);
const OTHER_SHA = "c".repeat(40);
const ISSUED_AT = "2026-12-20T00:00:00.000Z";
const COMPLETED_AT = "2026-12-20T00:05:00.000Z";

interface ExecutableTool {
  name: string;
  execute: (input: unknown, context: Record<string, unknown>) => Promise<unknown>;
}

function toolByName(tools: readonly unknown[], name: string): ExecutableTool {
  const found = tools.find(
    (item) => typeof item === "object" && item !== null && (item as { name?: unknown }).name === name,
  );
  assert.ok(found, `tool ${name} must be registered`);
  return found as ExecutableTool;
}

interface FakeCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function fakeSpawn(handler: (call: FakeCall) => Partial<SpawnResult> | undefined): {
  spawn: SpawnImpl;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const spawn: SpawnImpl = (command, args, options) => {
    const call: FakeCall = { command, args: [...args], options };
    calls.push(call);
    const result = handler(call) ?? {};
    return {
      status: result.status === undefined ? 0 : result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      ...(result.error !== undefined ? { error: result.error } : {}),
    };
  };
  return { spawn, calls };
}

function workOrder(cycleId = CYCLE_ID) {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId,
    task: "Fix typescript:S100 in crew/example.ts:12",
    reason: "Safe mechanical fix.",
    baseSha: BASE_SHA,
    issuedAt: ISSUED_AT,
  };
}

function buildReceipt(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    branch: `night/${CYCLE_ID}`,
    worktreeDir: `/tmp/nightcrew-wt-${CYCLE_ID}`,
    baseSha: BASE_SHA,
    candidateSha: CANDIDATE_SHA,
    commitsVsMain: 1,
    cliExit: 0,
    status: "built",
    completedAt: COMPLETED_AT,
    ...overrides,
  };
}

function verifierInput(overrides: Record<string, unknown> = {}) {
  return {
    cycleId: CYCLE_ID,
    branch: `night/${CYCLE_ID}`,
    baseSha: BASE_SHA,
    candidateSha: CANDIDATE_SHA,
    status: "approved",
    checks: [
      { name: "work-order", status: "passed" },
      { name: "build-receipt", status: "passed" },
      { name: "candidate-sha", status: "passed" },
    ],
    reason: "All consistency checks passed.",
    ...overrides,
  };
}

function seededStore(): CrewHandoffStore {
  const store = createInMemoryHandoffStore();
  store.putWorkOrder(workOrder());
  store.putBuildReceipt(buildReceipt());
  return store;
}

test("verifier tools: read_handoff_store returns authoritative records or nulls", async () => {
  const emptyStore = createInMemoryHandoffStore();
  const { spawn } = fakeSpawn(() => ({}));
  const emptyTools = createVerifierTools({
    repoRoot: "/repo",
    store: emptyStore,
    spawn,
  });
  const readEmpty = toolByName(emptyTools, "read_handoff_store");
  const emptySnapshot = (await readEmpty.execute({ cycleId: CYCLE_ID }, {})) as Record<
    string,
    unknown
  >;
  assert.deepEqual(emptySnapshot, {
    cycleId: CYCLE_ID,
    workOrder: null,
    buildReceipt: null,
    verifierReceipt: null,
  });

  const store = seededStore();
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const read = toolByName(tools, "read_handoff_store");
  const snapshot = (await read.execute({ cycleId: CYCLE_ID }, {})) as Record<string, unknown>;
  assert.equal(
    (snapshot.workOrder as Record<string, unknown>).task,
    workOrder().task,
  );
  assert.equal(
    (snapshot.buildReceipt as Record<string, unknown>).candidateSha,
    CANDIDATE_SHA,
  );
  assert.equal(snapshot.verifierReceipt, null);

  await assert.rejects(
    () => read.execute({ cycleId: "not-a-cycle" }, {}),
    /cycleId has an invalid format/,
  );
});

test("verifier tools: check_candidate_sha uses only read-only git queries", async () => {
  const store = seededStore();
  const { spawn, calls } = fakeSpawn((call) => {
    if (call.command !== "git") return undefined;
    if (call.args[0] === "rev-parse" && call.args[1] === "--verify") {
      return { status: 0, stdout: `${CANDIDATE_SHA}\n` };
    }
    if (call.args[0] === "cat-file" && call.args[1] === "-t") {
      return { status: 0, stdout: "commit\n" };
    }
    if (call.args[0] === "merge-base" && call.args[1] === "--is-ancestor") {
      return { status: 0 };
    }
    return { status: 1, stderr: "unexpected git command" };
  });
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const check = toolByName(tools, "check_candidate_sha");
  const result = (await check.execute(
    { cycleId: CYCLE_ID, baseSha: BASE_SHA, candidateSha: CANDIDATE_SHA },
    {},
  )) as Record<string, unknown>;

  assert.deepEqual(
    result,
    {
      cycleId: CYCLE_ID,
      branch: `night/${CYCLE_ID}`,
      baseSha: BASE_SHA,
      candidateSha: CANDIDATE_SHA,
      branchExists: true,
      branchHeadSha: CANDIDATE_SHA,
      branchMatchesCandidate: true,
      candidateIsCommit: true,
      descendsFromBase: true,
      differsFromBase: true,
    },
  );

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.command, "git");
    assert.equal(call.options.cwd, "/repo");
    assert.ok(call.options.timeoutMs !== undefined && call.options.timeoutMs > 0);
  }
  assert.deepEqual(calls[0].args, ["rev-parse", "--verify", `night/${CYCLE_ID}`]);
  assert.deepEqual(calls[1].args, ["cat-file", "-t", CANDIDATE_SHA]);
  assert.deepEqual(calls[2].args, ["merge-base", "--is-ancestor", BASE_SHA, CANDIDATE_SHA]);
  for (const call of calls) {
    const subcommand = call.args[0];
    assert.ok(
      subcommand === "rev-parse" || subcommand === "cat-file" || subcommand === "merge-base",
      `unexpected git subcommand ${String(subcommand)}`,
    );
  }
});

test("verifier tools: check_candidate_sha reports missing branch and non-commit SHAs honestly", async () => {
  const store = seededStore();
  const { spawn } = fakeSpawn((call) => {
    if (call.args[0] === "rev-parse") return { status: 128, stderr: "fatal: needed a single revision" };
    if (call.args[0] === "cat-file") return { status: 0, stdout: "tree\n" };
    return { status: 1 };
  });
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const check = toolByName(tools, "check_candidate_sha");
  const result = (await check.execute(
    { cycleId: CYCLE_ID, baseSha: BASE_SHA, candidateSha: OTHER_SHA },
    {},
  )) as Record<string, unknown>;
  assert.equal(result.branchExists, false);
  assert.equal(result.branchHeadSha, null);
  assert.equal(result.branchMatchesCandidate, false);
  assert.equal(result.candidateIsCommit, false);
  assert.equal(result.descendsFromBase, false);
  assert.equal(result.differsFromBase, true);
});

test("verifier tools: record_verifier_receipt enforces contract validation", async () => {
  const store = seededStore();
  const { spawn } = fakeSpawn(() => ({}));
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const record = toolByName(tools, "record_verifier_receipt");

  await assert.rejects(
    () => record.execute(verifierInput({ branch: "night/cyc-other" }), {}),
    /invalid VerifierReceipt/,
  );
  await assert.rejects(
    () => record.execute(verifierInput({ status: "rejected", reason: undefined }), {}),
    /invalid VerifierReceipt: reason: must be a non-empty string/,
  );
  {
    const { reason: _omitted, ...withoutReason } = verifierInput({ status: "rejected" });
    await assert.rejects(
      () => record.execute(withoutReason, {}),
      /reason: is required when status is "rejected"/,
    );
  }
  await assert.rejects(
    () => record.execute(verifierInput({ status: "rejected", reason: "" }), {}),
    /invalid VerifierReceipt/,
  );
  assert.equal(store.getVerifierReceipt(CYCLE_ID), undefined);
});

test("verifier tools: approval requires cross-record consistency with work order and built receipt", async () => {
  const { spawn } = fakeSpawn(() => ({}));

  const emptyStore = createInMemoryHandoffStore();
  const emptyTools = createVerifierTools({ repoRoot: "/repo", store: emptyStore, spawn });
  await assert.rejects(
    () =>
      toolByName(emptyTools, "record_verifier_receipt").execute(verifierInput(), {}),
    /cannot approve cycle cyc-20251220-001: no DelegationWorkOrder is stored/,
  );
  assert.equal(emptyStore.getVerifierReceipt(CYCLE_ID), undefined);

  const noBuildStore = createInMemoryHandoffStore();
  noBuildStore.putWorkOrder(workOrder());
  const noBuildTools = createVerifierTools({ repoRoot: "/repo", store: noBuildStore, spawn });
  await assert.rejects(
    () => toolByName(noBuildTools, "record_verifier_receipt").execute(verifierInput(), {}),
    /no FixerBuildReceipt is stored/,
  );

  const failedBuildStore = createInMemoryHandoffStore();
  failedBuildStore.putWorkOrder(workOrder());
  failedBuildStore.putBuildReceipt(buildReceipt({ status: "verification-failed" }));
  const failedTools = createVerifierTools({
    repoRoot: "/repo",
    store: failedBuildStore,
    spawn,
  });
  await assert.rejects(
    () => toolByName(failedTools, "record_verifier_receipt").execute(verifierInput(), {}),
    /build receipt status is "verification-failed", not "built"/,
  );

  const mismatchStore = createInMemoryHandoffStore();
  mismatchStore.putWorkOrder(workOrder());
  mismatchStore.putBuildReceipt(buildReceipt({ candidateSha: OTHER_SHA }));
  const mismatchTools = createVerifierTools({
    repoRoot: "/repo",
    store: mismatchStore,
    spawn,
  });
  await assert.rejects(
    () => toolByName(mismatchTools, "record_verifier_receipt").execute(verifierInput(), {}),
    /build receipt candidateSha does not match receipt candidateSha/,
  );

  const baseMismatchStore = createInMemoryHandoffStore();
  baseMismatchStore.putWorkOrder(workOrder());
  baseMismatchStore.putBuildReceipt(buildReceipt());
  const baseMismatchTools = createVerifierTools({
    repoRoot: "/repo",
    store: baseMismatchStore,
    spawn,
  });
  await assert.rejects(
    () =>
      toolByName(baseMismatchTools, "record_verifier_receipt").execute(
        verifierInput({ baseSha: OTHER_SHA }),
        {},
      ),
    /work order baseSha does not match receipt baseSha/,
  );
});

test("verifier tools: rejection is allowed without a build receipt and seals the cycle", async () => {
  const store = createInMemoryHandoffStore();
  store.putWorkOrder(workOrder());
  const { spawn } = fakeSpawn(() => ({}));
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const record = toolByName(tools, "record_verifier_receipt");

  const stored = (await record.execute(
    verifierInput({
      status: "rejected",
      reason: "no build receipt in store",
      checks: [{ name: "build-receipt", status: "failed", detail: "missing" }],
    }),
    {},
  )) as Record<string, unknown>;
  assert.equal(stored.status, "rejected");
  assert.equal(stored.reason, "no build receipt in store");
  assert.equal(typeof stored.verifiedAt, "string");

  assert.throws(
    () => store.putBuildReceipt(buildReceipt()),
    /immutable: a verifier receipt has already been stored/,
  );
  assert.throws(
    () => store.putVerifierReceipt(stored as never),
    /immutable: a verifier receipt has already been stored/,
  );
});

test("verifier tools: approved receipt is stored validated and immutable afterwards", async () => {
  const store = seededStore();
  const { spawn } = fakeSpawn(() => ({}));
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const record = toolByName(tools, "record_verifier_receipt");

  const stored = (await record.execute(verifierInput(), {})) as Record<string, unknown>;
  assert.equal(stored.status, "approved");
  assert.equal(stored.cycleId, CYCLE_ID);
  assert.equal(stored.branch, `night/${CYCLE_ID}`);
  assert.equal(stored.baseSha, BASE_SHA);
  assert.equal(stored.candidateSha, CANDIDATE_SHA);
  assert.equal(stored.schemaVersion, HANDOFF_SCHEMA_VERSION);
  assert.deepEqual(stored.checks, verifierInput().checks);
  assert.equal(store.getVerifierReceipt(CYCLE_ID)?.status, "approved");

  assert.throws(
    () => store.putVerifierReceipt({ ...stored, status: "rejected", reason: "late rewrite" }),
    /immutable: a verifier receipt has already been stored/,
  );
  assert.throws(
    () => store.putWorkOrder(workOrder()),
    /immutable: a verifier receipt has already been stored/,
  );
  assert.throws(
    () => store.putBuildReceipt(buildReceipt()),
    /immutable: a verifier receipt has already been stored/,
  );
});

test("verifier tools: one cycle's receipt does not block another cycle", async () => {
  const store = seededStore();
  const { spawn } = fakeSpawn(() => ({}));
  const tools = createVerifierTools({ repoRoot: "/repo", store, spawn });
  const record = toolByName(tools, "record_verifier_receipt");
  await record.execute(verifierInput(), {});
  store.putWorkOrder(workOrder(OTHER_CYCLE_ID));
  const other = (await record.execute(
    verifierInput({
      cycleId: OTHER_CYCLE_ID,
      branch: `night/${OTHER_CYCLE_ID}`,
      status: "rejected",
      reason: "no build receipt for this cycle",
    }),
    {},
  )) as Record<string, unknown>;
  assert.equal(other.cycleId, OTHER_CYCLE_ID);
  assert.equal(other.status, "rejected");
});
