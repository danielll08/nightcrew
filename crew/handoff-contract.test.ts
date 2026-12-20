import { test } from "node:test";
import { strict as assert } from "node:assert";
import type { HandoffRoutePolicy, JsonObject } from "@future-agi/omega-core";

type ContractModule = typeof import("./handoff-contract.js");
const contract: ContractModule = await import(
  new URL("./handoff-contract.ts", import.meta.url).href
);
const {
  BRANCH_PATTERN,
  CYCLE_ID_PATTERN,
  FIXER_TO_VERIFIER_PAYLOAD_SCHEMA,
  FULL_SHA_PATTERN,
  HANDOFF_SCHEMA_VERSION,
  TRIAGE_TO_FIXER_PAYLOAD_SCHEMA,
  VERIFIER_DECISION_SCHEMA,
  createInMemoryHandoffStore,
  validateDelegationWorkOrder,
  validateFixerBuildReceipt,
  validateFixerToVerifierPayload,
  validateTriageDecision,
  validateTriageToFixerPayload,
  validateVerifierReceipt,
} = contract;

// Compile-time proof: the schema constants are directly usable as Omega
// HandoffRoutePolicy.inputSchema (JsonObject) with no cast.
const ROUTE_POLICY_SCHEMA_PROBES: readonly HandoffRoutePolicy[] = [
  { toAgentId: "fixer", inputSchema: TRIAGE_TO_FIXER_PAYLOAD_SCHEMA },
  { toAgentId: "verifier", inputSchema: FIXER_TO_VERIFIER_PAYLOAD_SCHEMA },
  { toAgentId: "verifier", inputSchema: VERIFIER_DECISION_SCHEMA },
];
const JSON_OBJECT_SCHEMA_PROBES: readonly JsonObject[] = [
  TRIAGE_TO_FIXER_PAYLOAD_SCHEMA,
  FIXER_TO_VERIFIER_PAYLOAD_SCHEMA,
  VERIFIER_DECISION_SCHEMA,
];
void ROUTE_POLICY_SCHEMA_PROBES;
void JSON_OBJECT_SCHEMA_PROBES;

const CYCLE_ID = "cyc-20251220-001";
const OTHER_CYCLE_ID = "cyc-20251220-002";
const BASE_SHA = "a".repeat(40);
const CANDIDATE_SHA = "b".repeat(40);
const ISSUED_AT = "2025-12-20T01:02:03.000Z";
const COMPLETED_AT = "2025-12-20T02:03:04.000Z";
const VERIFIED_AT = "2025-12-20T03:04:05.000Z";

function validTriageDecision() {
  return {
    action: "delegate" as const,
    risk: "safe" as const,
    task: "Fix typescript:S100 in crew/example.ts:12",
    reason: "Small mechanical fix.",
  };
}

function validWorkOrder(cycleId = CYCLE_ID) {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId,
    task: "Fix typescript:S100 in crew/example.ts:12",
    reason: "Safe mechanical fix.",
    baseSha: BASE_SHA,
    issuedAt: ISSUED_AT,
  };
}

function validBuildReceipt(overrides: Record<string, unknown> = {}) {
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

function validVerifierReceipt(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    branch: `night/${CYCLE_ID}`,
    baseSha: BASE_SHA,
    candidateSha: CANDIDATE_SHA,
    status: "approved",
    checks: [
      { name: "npm test", status: "passed", detail: "all green" },
      { name: "diff-size", status: "skipped" },
    ],
    verifiedAt: VERIFIED_AT,
    ...overrides,
  };
}

function validTriageToFixerPayload() {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    task: "Fix typescript:S100 in crew/example.ts:12",
    baseSha: BASE_SHA,
    reason: "Safe mechanical fix.",
  };
}

function validFixerToVerifierPayload() {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    branch: `night/${CYCLE_ID}`,
    baseSha: BASE_SHA,
    candidateSha: CANDIDATE_SHA,
  };
}

test("handoff contract: valid examples validate successfully", () => {
  const triage = validateTriageDecision(validTriageDecision());
  assert.equal(triage.ok, true);
  if (triage.ok) assert.deepEqual(triage.value, validTriageDecision());

  for (const action of ["delegate", "monitor", "needs-human", "idle"]) {
    assert.equal(validateTriageDecision({ ...validTriageDecision(), action }).ok, true);
  }
  for (const risk of ["safe", "risky"]) {
    assert.equal(validateTriageDecision({ ...validTriageDecision(), risk }).ok, true);
  }

  const workOrder = validateDelegationWorkOrder(validWorkOrder());
  assert.equal(workOrder.ok, true);
  if (workOrder.ok) assert.deepEqual(workOrder.value, validWorkOrder());

  const built = validateFixerBuildReceipt(validBuildReceipt());
  assert.equal(built.ok, true);
  if (built.ok) assert.deepEqual(built.value, validBuildReceipt());

  for (const status of ["cli-failed", "worktree-failed", "model-unavailable"]) {
    const receipt = validateFixerBuildReceipt(
      validBuildReceipt({ status, candidateSha: null, cliExit: null }),
    );
    assert.equal(receipt.ok, true, `status ${status} should validate`);
  }
  const noCommits = validateFixerBuildReceipt(
    validBuildReceipt({ status: "no-commits", candidateSha: null, commitsVsMain: 0, cliExit: 0 }),
  );
  assert.equal(noCommits.ok, true);

  const approved = validateVerifierReceipt(validVerifierReceipt());
  assert.equal(approved.ok, true);
  if (approved.ok) assert.deepEqual(approved.value, validVerifierReceipt());

  const approvedNoReason = validateVerifierReceipt(
    validVerifierReceipt({ checks: [{ name: "npm test", status: "passed" }] }),
  );
  assert.equal(approvedNoReason.ok, true);

  const rejected = validateVerifierReceipt(
    validVerifierReceipt({ status: "rejected", reason: "npm test failed" }),
  );
  assert.equal(rejected.ok, true);
  if (rejected.ok) assert.equal(rejected.value.reason, "npm test failed");

  const triagePayload = validateTriageToFixerPayload(validTriageToFixerPayload());
  assert.equal(triagePayload.ok, true);
  const minimalTriagePayload = validTriageToFixerPayload();
  delete (minimalTriagePayload as Record<string, unknown>).reason;
  assert.equal(validateTriageToFixerPayload(minimalTriagePayload).ok, true);

  const fixerPayload = validateFixerToVerifierPayload(validFixerToVerifierPayload());
  assert.equal(fixerPayload.ok, true);
  if (fixerPayload.ok) assert.deepEqual(fixerPayload.value, validFixerToVerifierPayload());
});

test("handoff contract: rejects non-objects, missing fields, extra fields, and wrong types", () => {
  const validators = [
    ["triage", validateTriageDecision, validTriageDecision()],
    ["work order", validateDelegationWorkOrder, validWorkOrder()],
    ["build receipt", validateFixerBuildReceipt, validBuildReceipt()],
    ["verifier receipt", validateVerifierReceipt, validVerifierReceipt()],
    ["triage payload", validateTriageToFixerPayload, validTriageToFixerPayload()],
    ["fixer payload", validateFixerToVerifierPayload, validFixerToVerifierPayload()],
  ] as const;

  for (const [label, validator, valid] of validators) {
    for (const bad of [null, undefined, [], "text", 42, true]) {
      const result = validator(bad);
      assert.equal(result.ok, false, `${label} should reject ${String(bad)}`);
      if (!result.ok) assert.ok(result.errors.length > 0);
    }

    const extra = { ...(valid as Record<string, unknown>), unexpected: true };
    const extraResult = validator(extra);
    assert.equal(extraResult.ok, false, `${label} should reject extra fields`);
    if (!extraResult.ok) {
      assert.ok(extraResult.errors.some((error) => error.includes("unexpected")));
    }

    for (const key of Object.keys(valid as Record<string, unknown>)) {
      if (label === "triage payload" && key === "reason") continue;
      const missing = { ...(valid as Record<string, unknown>) };
      delete missing[key];
      const missingResult = validator(missing);
      assert.equal(missingResult.ok, false, `${label} should reject missing ${key}`);
      if (!missingResult.ok) {
        assert.ok(
          missingResult.errors.some((error) => error.startsWith(key)),
          `${label} missing ${key} error should name the field`,
        );
      }
    }
  }

  const badAction = validateTriageDecision({ ...validTriageDecision(), action: "merge" });
  assert.equal(badAction.ok, false);
  if (!badAction.ok) assert.ok(badAction.errors.some((error) => error.includes("action")));

  const emptyTask = validateTriageDecision({ ...validTriageDecision(), task: "   " });
  assert.equal(emptyTask.ok, false);
  if (!emptyTask.ok) assert.ok(emptyTask.errors.some((error) => error.includes("task")));

  const wrongSchema = validateDelegationWorkOrder({ ...validWorkOrder(), schemaVersion: 2 });
  assert.equal(wrongSchema.ok, false);

  const wrongTaskType = validateDelegationWorkOrder({ ...validWorkOrder(), task: 7 });
  assert.equal(wrongTaskType.ok, false);

  const wrongBaseShaType = validateFixerToVerifierPayload({
    ...validFixerToVerifierPayload(),
    baseSha: 123,
  });
  assert.equal(wrongBaseShaType.ok, false);
});

test("handoff contract: cycle id, SHA, and timestamp boundaries", () => {
  assert.match(CYCLE_ID_PATTERN, /\\d\{3,\}/);
  assert.match(FULL_SHA_PATTERN, /\[0-9a-f\]\{40\}/);
  const base = validWorkOrder();
  for (const cycleId of [
    "cyc-20251220-001",
    "cyc-20251220-999",
    "cyc-20251220-1000",
    "cyc-20251220-0000001",
  ]) {
    assert.equal(validateDelegationWorkOrder({ ...base, cycleId }).ok, true, cycleId);
  }
  for (const cycleId of [
    "cyc-2025122-001",
    "cyc-20251220-01",
    "cyc-20251220-",
    "CYC-20251220-001",
    "night/cyc-20251220-001",
    "cyc-20251220-001-extra",
    "cyc-20251220-00a",
    "",
  ]) {
    const result = validateDelegationWorkOrder({ ...base, cycleId });
    assert.equal(result.ok, false, `cycleId ${cycleId} should reject`);
    if (!result.ok) assert.ok(result.errors.some((error) => error.includes("cycleId")));
  }

  assert.equal(BASE_SHA.length, 40);
  assert.equal(validateDelegationWorkOrder({ ...base, baseSha: "0123456789abcdef".repeat(2) + "abcdabcd" }).ok, true);
  for (const baseSha of [
    "a".repeat(39),
    "a".repeat(41),
    "A".repeat(40),
    "g".repeat(40),
    BASE_SHA.toUpperCase(),
    ` ${BASE_SHA}`,
    `${BASE_SHA} `,
    "",
  ]) {
    const result = validateDelegationWorkOrder({ ...base, baseSha });
    assert.equal(result.ok, false, `baseSha ${baseSha} should reject`);
    if (!result.ok) assert.ok(result.errors.some((error) => error.includes("baseSha")));
  }

  assert.equal(validateDelegationWorkOrder({ ...base, issuedAt: "2024-02-29T23:59:59Z" }).ok, true);
  for (const issuedAt of [
    "2025-02-29T00:00:00Z",
    "2025-13-01T00:00:00Z",
    "2025-01-32T00:00:00Z",
    "2025-01-01T24:00:00Z",
    "2025-01-01T00:00:00",
    "2025-01-01T00:00:00+00:00",
    "not-a-date",
    "",
  ]) {
    const result = validateDelegationWorkOrder({ ...base, issuedAt });
    assert.equal(result.ok, false, `issuedAt ${issuedAt} should reject`);
    if (!result.ok) assert.ok(result.errors.some((error) => error.includes("issuedAt")));
  }

  assert.equal(
    validateFixerToVerifierPayload({
      ...validFixerToVerifierPayload(),
      cycleId: OTHER_CYCLE_ID,
      branch: `night/${CYCLE_ID}`,
    }).ok,
    false,
    "branch must match cycleId",
  );
  assert.equal(
    validateFixerToVerifierPayload({
      ...validFixerToVerifierPayload(),
      branch: `night/${CYCLE_ID}-extra`,
    }).ok,
    false,
  );
  assert.equal(
    validateFixerToVerifierPayload({ ...validFixerToVerifierPayload(), branch: "main" }).ok,
    false,
  );
});

test("handoff contract: build-state consistency rules", () => {
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ candidateSha: null })).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ commitsVsMain: 0 })).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ commitsVsMain: -1 })).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ commitsVsMain: 1.5 })).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ commitsVsMain: "1" })).ok,
    false,
  );

  for (const status of ["cli-failed", "no-commits", "worktree-failed", "model-unavailable"]) {
    const withCandidate = validateFixerBuildReceipt(
      validBuildReceipt({ status, candidateSha: CANDIDATE_SHA, commitsVsMain: status === "no-commits" ? 0 : 1 }),
    );
    assert.equal(withCandidate.ok, false, `${status} must not carry a candidateSha`);
  }

  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "no-commits", candidateSha: null, commitsVsMain: 2 }),
    ).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "cli-failed", candidateSha: null, cliExit: "1" }),
    ).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "cli-failed", candidateSha: null, cliExit: 1.5 }),
    ).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "cli-failed", candidateSha: null, cliExit: 1 }),
    ).ok,
    true,
  );
  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "built", cliExit: null }),
    ).ok,
    true,
  );
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ status: "merged" })).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(validBuildReceipt({ status: "verification-failed" })).ok,
    true,
  );
  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "verification-failed", candidateSha: null }),
    ).ok,
    false,
  );
  assert.equal(
    validateFixerBuildReceipt(
      validBuildReceipt({ status: "verification-failed", commitsVsMain: 0 }),
    ).ok,
    false,
  );
});

test("handoff contract: verifier rejected requires non-empty reason", () => {
  const withoutReason = validVerifierReceipt({ status: "rejected" });
  const missing = validateVerifierReceipt(withoutReason);
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.ok(missing.errors.some((error) => error.startsWith("reason")));
  }

  const empty = validateVerifierReceipt({ ...withoutReason, reason: "  " });
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.ok(empty.errors.some((error) => error.startsWith("reason")));
  }

  const nullReason = validateVerifierReceipt({ ...withoutReason, reason: null });
  assert.equal(nullReason.ok, false);

  const approvedEmptyReason = validateVerifierReceipt(
    validVerifierReceipt({ reason: "" }),
  );
  assert.equal(approvedEmptyReason.ok, false, "present reason must still be non-empty");

  const badChecks = validateVerifierReceipt(validVerifierReceipt({ checks: "npm test" }));
  assert.equal(badChecks.ok, false);
  const badCheckStatus = validateVerifierReceipt(
    validVerifierReceipt({ checks: [{ name: "npm test", status: "ok" }] }),
  );
  assert.equal(badCheckStatus.ok, false);
  const extraCheckField = validateVerifierReceipt(
    validVerifierReceipt({ checks: [{ name: "npm test", status: "passed", output: "x" }] }),
  );
  assert.equal(extraCheckField.ok, false);
  const badDetail = validateVerifierReceipt(
    validVerifierReceipt({ checks: [{ name: "npm test", status: "failed", detail: 3 }] }),
  );
  assert.equal(badDetail.ok, false);
  const missingCheckField = validateVerifierReceipt(
    validVerifierReceipt({ checks: [{ name: "npm test" }] }),
  );
  assert.equal(missingCheckField.ok, false);
});

test("handoff contract: store round-trips defensively and validates puts", () => {
  const store = createInMemoryHandoffStore();

  const workOrder = validWorkOrder();
  store.putWorkOrder(workOrder);
  workOrder.task = "mutated input";
  const storedWork = store.getWorkOrder(CYCLE_ID);
  assert.ok(storedWork);
  assert.equal(storedWork.task, validWorkOrder().task);
  storedWork.task = "mutated output";
  assert.equal(store.getWorkOrder(CYCLE_ID)?.task, validWorkOrder().task);
  assert.equal(store.getWorkOrder("cyc-20251220-999"), undefined);

  const build = validBuildReceipt();
  store.putBuildReceipt(build);
  build.worktreeDir = "/mutated";
  const storedBuild = store.getBuildReceipt(CYCLE_ID);
  assert.ok(storedBuild);
  assert.equal(storedBuild.worktreeDir, validBuildReceipt().worktreeDir);
  storedBuild.status = "cli-failed";
  assert.equal(store.getBuildReceipt(CYCLE_ID)?.status, "built");

  const verifier = validVerifierReceipt({ checks: [{ name: "npm test", status: "passed" }] });
  store.putVerifierReceipt(verifier);
  const checks = verifier.checks;
  checks[0].status = "failed";
  assert.equal(store.getVerifierReceipt(CYCLE_ID)?.checks[0].status, "passed");
  const storedVerifier = store.getVerifierReceipt(CYCLE_ID);
  assert.ok(storedVerifier);
  storedVerifier.checks[0].name = "mutated";
  assert.equal(store.getVerifierReceipt(CYCLE_ID)?.checks[0].name, "npm test");

  const snapshot = store.snapshot();
  assert.equal(snapshot.maxEntries, 40);
  assert.equal(snapshot.cycles.length, 1);
  assert.equal(snapshot.cycles[0].cycleId, CYCLE_ID);
  (snapshot.cycles as unknown as Array<{ cycleId: string }>)[0].cycleId = "mutated";
  snapshot.cycles[0].workOrder!.task = "mutated snapshot";
  assert.equal(store.snapshot().cycles[0].cycleId, CYCLE_ID);
  assert.equal(store.snapshot().cycles[0].workOrder?.task, validWorkOrder().task);

  assert.throws(() => store.putWorkOrder({ ...validWorkOrder(), baseSha: "bad" }), TypeError);
  assert.throws(() => store.putWorkOrder({ ...validWorkOrder(OTHER_CYCLE_ID), extra: true }), TypeError);
  assert.throws(() => store.putBuildReceipt({ ...validBuildReceipt({ cycleId: OTHER_CYCLE_ID }), status: "built", candidateSha: null }), TypeError);
  assert.throws(
    () => store.putVerifierReceipt(validVerifierReceipt({ cycleId: OTHER_CYCLE_ID, status: "rejected" })),
    TypeError,
  );
  assert.throws(() => store.putVerifierReceipt(null), TypeError);
  assert.equal(store.getVerifierReceipt(OTHER_CYCLE_ID), undefined);
});

test("handoff contract: verifier receipt seals the cycle immutably", () => {
  const store = createInMemoryHandoffStore();
  store.putWorkOrder(validWorkOrder());
  store.putBuildReceipt(validBuildReceipt());
  store.putVerifierReceipt(validVerifierReceipt());

  assert.throws(
    () => store.putWorkOrder({ ...validWorkOrder(), task: "replacement" }),
    (error: unknown) => error instanceof TypeError && /immutable/.test(error.message),
  );
  assert.throws(
    () => store.putBuildReceipt(validBuildReceipt({ worktreeDir: "/other" })),
    (error: unknown) => error instanceof TypeError && /immutable/.test(error.message),
  );
  assert.throws(
    () => store.putVerifierReceipt(validVerifierReceipt({ status: "rejected", reason: "changed" })),
    (error: unknown) => error instanceof TypeError && /immutable/.test(error.message),
  );

  assert.equal(store.getWorkOrder(CYCLE_ID)?.task, validWorkOrder().task);
  assert.equal(store.getBuildReceipt(CYCLE_ID)?.worktreeDir, validBuildReceipt().worktreeDir);
  assert.equal(store.getVerifierReceipt(CYCLE_ID)?.status, "approved");

  store.putWorkOrder(validWorkOrder(OTHER_CYCLE_ID));
  assert.equal(store.getWorkOrder(OTHER_CYCLE_ID)?.cycleId, OTHER_CYCLE_ID);

  const verifierFirst = createInMemoryHandoffStore();
  verifierFirst.putVerifierReceipt(validVerifierReceipt());
  assert.throws(() => verifierFirst.putWorkOrder(validWorkOrder()), TypeError);
  assert.throws(() => verifierFirst.putBuildReceipt(validBuildReceipt()), TypeError);
});

test("handoff contract: bounded FIFO eviction preserves remaining cycles", () => {
  const store = createInMemoryHandoffStore(2);
  store.putWorkOrder(validWorkOrder());
  store.putWorkOrder(validWorkOrder(OTHER_CYCLE_ID));
  store.putBuildReceipt(validBuildReceipt());
  store.putBuildReceipt({
    ...validBuildReceipt({ cycleId: OTHER_CYCLE_ID, branch: `night/${OTHER_CYCLE_ID}` }),
  });

  // Updating cycle 1 must not refresh its FIFO position.
  store.putWorkOrder({ ...validWorkOrder(), task: "updated cycle 1" });
  assert.deepEqual(
    store.snapshot().cycles.map((cycle) => cycle.cycleId),
    [CYCLE_ID, OTHER_CYCLE_ID],
  );

  const thirdCycle = "cyc-20251220-003";
  store.putWorkOrder(validWorkOrder(thirdCycle));
  assert.equal(store.getWorkOrder(CYCLE_ID), undefined);
  assert.equal(store.getBuildReceipt(CYCLE_ID), undefined);
  assert.equal(store.getWorkOrder(OTHER_CYCLE_ID)?.cycleId, OTHER_CYCLE_ID);
  assert.equal(
    store.getBuildReceipt(OTHER_CYCLE_ID)?.branch,
    `night/${OTHER_CYCLE_ID}`,
  );
  assert.equal(store.getWorkOrder(thirdCycle)?.cycleId, thirdCycle);
  assert.deepEqual(
    store.snapshot().cycles.map((cycle) => cycle.cycleId),
    [OTHER_CYCLE_ID, thirdCycle],
  );

  // FIFO also evicts the oldest cycle when it holds only a verifier receipt.
  const verifierOnly = createInMemoryHandoffStore(2);
  verifierOnly.putVerifierReceipt(validVerifierReceipt());
  verifierOnly.putWorkOrder(validWorkOrder(OTHER_CYCLE_ID));
  verifierOnly.putWorkOrder(validWorkOrder(thirdCycle));
  assert.equal(verifierOnly.getVerifierReceipt(CYCLE_ID), undefined);
  assert.equal(verifierOnly.getWorkOrder(OTHER_CYCLE_ID)?.cycleId, OTHER_CYCLE_ID);
  assert.equal(verifierOnly.getWorkOrder(thirdCycle)?.cycleId, thirdCycle);

  assert.throws(() => createInMemoryHandoffStore(0), RangeError);
  assert.throws(() => createInMemoryHandoffStore(-1), RangeError);
  assert.throws(() => createInMemoryHandoffStore(1.5), RangeError);
});

test("handoff contract: schemas satisfy Omega JsonObject assignability", () => {
  assert.equal(ROUTE_POLICY_SCHEMA_PROBES.length, 3);
  assert.equal(JSON_OBJECT_SCHEMA_PROBES.length, 3);
  for (const policy of ROUTE_POLICY_SCHEMA_PROBES) {
    assert.equal(typeof policy.toAgentId, "string");
    assert.ok(policy.inputSchema);
  }
});

test("handoff contract: hostile getters cannot smuggle unvalidated values", () => {
  let actionReads = 0;
  let riskReads = 0;
  let taskReads = 0;
  let reasonReads = 0;
  const hostileTriage = {
    get action() {
      actionReads++;
      return actionReads === 1 ? "delegate" : "merge";
    },
    get risk() {
      riskReads++;
      return riskReads === 1 ? "safe" : "risky";
    },
    get task() {
      taskReads++;
      return taskReads === 1 ? "Fix typescript:S100" : 42;
    },
    get reason() {
      reasonReads++;
      return reasonReads === 1 ? "Small mechanical fix." : "mutated";
    },
  };
  const triageResult = validateTriageDecision(hostileTriage);
  assert.equal(triageResult.ok, true);
  if (triageResult.ok) {
    assert.deepEqual(triageResult.value, {
      action: "delegate",
      risk: "safe",
      task: "Fix typescript:S100",
      reason: "Small mechanical fix.",
    });
  }
  assert.equal(actionReads, 1);
  assert.equal(riskReads, 1);
  assert.equal(taskReads, 1);
  assert.equal(reasonReads, 1);

  let checksReads = 0;
  let nameReads = 0;
  let checkStatusReads = 0;
  let detailReads = 0;
  const hostileCheck = {
    get name() {
      nameReads++;
      return nameReads === 1 ? "npm test" : 42;
    },
    get status() {
      checkStatusReads++;
      return checkStatusReads === 1 ? "passed" : "failed";
    },
    get detail() {
      detailReads++;
      return detailReads === 1 ? "all green" : 99;
    },
  };
  const hostileReceipt = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    branch: `night/${CYCLE_ID}`,
    baseSha: BASE_SHA,
    candidateSha: CANDIDATE_SHA,
    status: "approved",
    get checks() {
      checksReads++;
      return checksReads === 1 ? [hostileCheck] : [];
    },
    verifiedAt: VERIFIED_AT,
  };
  const verifierResult = validateVerifierReceipt(hostileReceipt);
  assert.equal(verifierResult.ok, true);
  if (verifierResult.ok) {
    assert.deepEqual(verifierResult.value.checks, [
      { name: "npm test", status: "passed", detail: "all green" },
    ]);
  }
  assert.equal(checksReads, 1);
  assert.equal(nameReads, 1);
  assert.equal(checkStatusReads, 1);
  assert.equal(detailReads, 1);
});

test("handoff contract: exported JSON schemas match Omega route policy needs", () => {
  assert.equal(HANDOFF_SCHEMA_VERSION, 1);

  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.type, "object");
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.additionalProperties, false);
  assert.deepEqual(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.required, [
    "schemaVersion",
    "cycleId",
    "task",
    "baseSha",
  ]);
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.schemaVersion.const, 1);
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.cycleId.pattern, CYCLE_ID_PATTERN);
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.baseSha.pattern, FULL_SHA_PATTERN);
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.task.minLength, 1);
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.reason.minLength, 1);
  assert.equal(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.required.includes("reason"), false);

  assert.equal(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.type, "object");
  assert.equal(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.additionalProperties, false);
  assert.deepEqual(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.required, [
    "schemaVersion",
    "cycleId",
    "branch",
    "baseSha",
    "candidateSha",
  ]);
  assert.equal(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.properties.schemaVersion.const, 1);
  assert.equal(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.properties.cycleId.pattern, CYCLE_ID_PATTERN);
  assert.equal(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.properties.branch.pattern, BRANCH_PATTERN);
  assert.equal(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.properties.baseSha.pattern, FULL_SHA_PATTERN);
  assert.equal(
    FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.properties.candidateSha.pattern,
    FULL_SHA_PATTERN,
  );

  assert.equal(VERIFIER_DECISION_SCHEMA.type, "object");
  assert.equal(VERIFIER_DECISION_SCHEMA.additionalProperties, false);
  assert.deepEqual(VERIFIER_DECISION_SCHEMA.required, [
    "schemaVersion",
    "cycleId",
    "candidateSha",
    "status",
    "reason",
  ]);
  assert.equal(VERIFIER_DECISION_SCHEMA.properties.schemaVersion.const, 1);
  assert.equal(VERIFIER_DECISION_SCHEMA.properties.cycleId.pattern, CYCLE_ID_PATTERN);
  assert.equal(VERIFIER_DECISION_SCHEMA.properties.candidateSha.pattern, FULL_SHA_PATTERN);
  assert.deepEqual(VERIFIER_DECISION_SCHEMA.properties.status.enum, ["approved", "rejected"]);
  assert.equal(VERIFIER_DECISION_SCHEMA.properties.reason.minLength, 1);

  const branchForCycle = new RegExp(FIXER_TO_VERIFIER_PAYLOAD_SCHEMA.properties.branch.pattern!);
  assert.equal(branchForCycle.test(`night/${CYCLE_ID}`), true);
  assert.equal(branchForCycle.test(`night/${CYCLE_ID}-x`), false);
  assert.equal(new RegExp(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.cycleId.pattern!).test(CYCLE_ID), true);
  assert.equal(new RegExp(TRIAGE_TO_FIXER_PAYLOAD_SCHEMA.properties.baseSha.pattern!).test(CANDIDATE_SHA), true);
});
