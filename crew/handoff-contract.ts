/**
 * NS-7A shared Omega handoff contract.
 *
 * Model prose and raw handoff payloads are only carriers of intent, never
 * authority. Authority for verification and merge eligibility comes from
 * validated, typed receipts held in an authoritative bounded store.
 *
 * This module is dependency-free on purpose so it can be imported by Omega
 * agents, the production night loop, and isolated contract tests alike.
 */

export const HANDOFF_SCHEMA_VERSION = 1 as const;

export const CYCLE_ID_PATTERN = "^cyc-\\d{8}-\\d{3,}$";
export const FULL_SHA_PATTERN = "^[0-9a-f]{40}$";
export const BRANCH_PATTERN = "^night/cyc-\\d{8}-\\d{3,}$";

const CYCLE_ID_RE = new RegExp(CYCLE_ID_PATTERN);
const FULL_SHA_RE = new RegExp(FULL_SHA_PATTERN);
const BRANCH_RE = new RegExp(BRANCH_PATTERN);
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

export type CycleId = string;
export type GitSha = string;

export type TriageAction = "delegate" | "monitor" | "needs-human" | "idle";
export type TriageRisk = "safe" | "risky";

export interface TriageDecision {
  action: TriageAction;
  risk: TriageRisk;
  task: string;
  reason: string;
}

export interface DelegationWorkOrder {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  cycleId: CycleId;
  task: string;
  reason: string;
  baseSha: GitSha;
  issuedAt: string;
}

export type FixerBuildStatus =
  | "built"
  | "verification-failed"
  | "cli-failed"
  | "no-commits"
  | "worktree-failed"
  | "model-unavailable";

export interface FixerBuildReceipt {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  cycleId: CycleId;
  branch: string;
  worktreeDir: string;
  baseSha: GitSha;
  candidateSha: GitSha | null;
  commitsVsMain: number;
  cliExit: number | null;
  status: FixerBuildStatus;
  completedAt: string;
}

export type VerifierStatus = "approved" | "rejected";

export interface VerificationCheck {
  name: string;
  status: "passed" | "failed" | "skipped";
  detail?: string;
}

export interface VerifierReceipt {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  cycleId: CycleId;
  branch: string;
  baseSha: GitSha;
  candidateSha: GitSha;
  status: VerifierStatus;
  checks: VerificationCheck[];
  verifiedAt: string;
  reason?: string;
}

export interface TriageToFixerPayload {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  cycleId: CycleId;
  task: string;
  baseSha: GitSha;
  reason?: string;
}

export interface FixerToVerifierPayload {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  cycleId: CycleId;
  branch: string;
  baseSha: GitSha;
  candidateSha: GitSha;
}

export interface VerifierDecision {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  cycleId: CycleId;
  candidateSha: GitSha;
  status: VerifierStatus;
  reason: string;
}

export type HandoffJsonPrimitive = string | number | boolean | null;
export type HandoffJsonValue =
  | HandoffJsonPrimitive
  | HandoffJsonValue[]
  | { [key: string]: HandoffJsonValue };
export type HandoffSchemaProperty = { [key: string]: HandoffJsonValue };
export type HandoffObjectSchema = {
  type: "object";
  additionalProperties: false;
  required: string[];
  properties: { [key: string]: HandoffSchemaProperty };
};

/** JSON Schema for Omega `handoffPolicies[].inputSchema` on the triager -> fixer route. */
export const TRIAGE_TO_FIXER_PAYLOAD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "cycleId", "task", "baseSha"],
  properties: {
    schemaVersion: { const: HANDOFF_SCHEMA_VERSION },
    cycleId: { type: "string", pattern: CYCLE_ID_PATTERN },
    task: { type: "string", minLength: 1 },
    baseSha: { type: "string", pattern: FULL_SHA_PATTERN },
    reason: { type: "string", minLength: 1 },
  },
} satisfies HandoffObjectSchema;

/** JSON Schema for Omega `handoffPolicies[].inputSchema` on the fixer -> verifier route. */
export const FIXER_TO_VERIFIER_PAYLOAD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "cycleId", "branch", "baseSha", "candidateSha"],
  properties: {
    schemaVersion: { const: HANDOFF_SCHEMA_VERSION },
    cycleId: { type: "string", pattern: CYCLE_ID_PATTERN },
    branch: { type: "string", pattern: BRANCH_PATTERN },
    baseSha: { type: "string", pattern: FULL_SHA_PATTERN },
    candidateSha: { type: "string", pattern: FULL_SHA_PATTERN },
  },
} satisfies HandoffObjectSchema;

/** JSON Schema for the verifier's final structured reply. */
export const VERIFIER_DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "cycleId", "candidateSha", "status", "reason"],
  properties: {
    schemaVersion: { const: HANDOFF_SCHEMA_VERSION },
    cycleId: { type: "string", pattern: CYCLE_ID_PATTERN },
    candidateSha: { type: "string", pattern: FULL_SHA_PATTERN },
    status: { type: "string", enum: ["approved", "rejected"] },
    reason: { type: "string", minLength: 1 },
  },
} satisfies HandoffObjectSchema;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millisecond = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

function checkRequired(
  obj: Record<string, unknown>,
  required: readonly string[],
  errors: string[],
  prefix = "",
): void {
  for (const key of required) {
    if (!Object.hasOwn(obj, key)) {
      errors.push(`${prefix}${key}: is required`);
    }
  }
}

function rejectUnexpected(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  errors: string[],
  prefix = "",
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      errors.push(`${prefix}${key}: unexpected property`);
    }
  }
}

function validateSchemaVersionField(obj: Record<string, unknown>, errors: string[]): void {
  if (!Object.hasOwn(obj, "schemaVersion")) return;
  if (obj.schemaVersion !== HANDOFF_SCHEMA_VERSION) {
    errors.push(`schemaVersion: must be ${HANDOFF_SCHEMA_VERSION}`);
  }
}

function validateCycleIdField(
  obj: Record<string, unknown>,
  errors: string[],
  key = "cycleId",
): CycleId | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (typeof value !== "string" || !CYCLE_ID_RE.test(value)) {
    errors.push(`${key}: must match ${CYCLE_ID_PATTERN}`);
    return undefined;
  }
  return value;
}

function validateFullShaField(
  obj: Record<string, unknown>,
  key: string,
  errors: string[],
): GitSha | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (typeof value !== "string" || !FULL_SHA_RE.test(value)) {
    errors.push(`${key}: must be a 40-character lowercase hex SHA`);
    return undefined;
  }
  return value;
}

function validateNonEmptyStringField(
  obj: Record<string, unknown>,
  key: string,
  errors: string[],
): string | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (!isNonEmptyString(value)) {
    errors.push(`${key}: must be a non-empty string`);
    return undefined;
  }
  return value;
}

function validateTimestampField(
  obj: Record<string, unknown>,
  key: string,
  errors: string[],
): string | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (typeof value !== "string" || !isValidIsoTimestamp(value)) {
    errors.push(`${key}: must be a valid ISO 8601 UTC timestamp`);
    return undefined;
  }
  return value;
}

function validateBranchField(
  obj: Record<string, unknown>,
  cycleId: CycleId | undefined,
  errors: string[],
): string | undefined {
  if (!Object.hasOwn(obj, "branch")) return undefined;
  const value = obj.branch;
  if (!isNonEmptyString(value)) {
    errors.push("branch: must be a non-empty string");
    return undefined;
  }
  if (!BRANCH_RE.test(value)) {
    errors.push(`branch: must match ${BRANCH_PATTERN}`);
    return undefined;
  }
  if (cycleId !== undefined && value !== `night/${cycleId}`) {
    errors.push(`branch: must equal night/${cycleId}`);
    return undefined;
  }
  return value;
}

function isTriageAction(value: unknown): value is TriageAction {
  return value === "delegate" || value === "monitor" || value === "needs-human" || value === "idle";
}

function isTriageRisk(value: unknown): value is TriageRisk {
  return value === "safe" || value === "risky";
}

function isFixerBuildStatus(value: unknown): value is FixerBuildStatus {
  return (
    value === "built" ||
    value === "verification-failed" ||
    value === "cli-failed" ||
    value === "no-commits" ||
    value === "worktree-failed" ||
    value === "model-unavailable"
  );
}

function isVerifierStatus(value: unknown): value is VerifierStatus {
  return value === "approved" || value === "rejected";
}

function isCheckStatus(value: unknown): value is VerificationCheck["status"] {
  return value === "passed" || value === "failed" || value === "skipped";
}

export function validateTriageDecision(input: unknown): ValidationResult<TriageDecision> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["expected a plain object"] };
  }
  const errors: string[] = [];
  const required = ["action", "risk", "task", "reason"];
  checkRequired(input, required, errors);
  rejectUnexpected(input, required, errors);

  const hasAction = Object.hasOwn(input, "action");
  const action = hasAction ? input.action : undefined;
  if (hasAction && !isTriageAction(action)) {
    errors.push('action: must be one of "delegate", "monitor", "needs-human", "idle"');
  }
  const hasRisk = Object.hasOwn(input, "risk");
  const risk = hasRisk ? input.risk : undefined;
  if (hasRisk && !isTriageRisk(risk)) {
    errors.push('risk: must be one of "safe", "risky"');
  }
  const hasTask = Object.hasOwn(input, "task");
  const task = hasTask ? input.task : undefined;
  if (hasTask && !isNonEmptyString(task)) {
    errors.push("task: must be a non-empty string");
  }
  const hasReason = Object.hasOwn(input, "reason");
  const reason = hasReason ? input.reason : undefined;
  if (hasReason && !isNonEmptyString(reason)) {
    errors.push("reason: must be a non-empty string");
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      action: action as TriageAction,
      risk: risk as TriageRisk,
      task: task as string,
      reason: reason as string,
    },
  };
}

export function validateDelegationWorkOrder(
  input: unknown,
): ValidationResult<DelegationWorkOrder> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["expected a plain object"] };
  }
  const errors: string[] = [];
  const required = ["schemaVersion", "cycleId", "task", "reason", "baseSha", "issuedAt"];
  checkRequired(input, required, errors);
  rejectUnexpected(input, required, errors);

  validateSchemaVersionField(input, errors);
  const cycleId = validateCycleIdField(input, errors);
  const task = validateNonEmptyStringField(input, "task", errors);
  const reason = validateNonEmptyStringField(input, "reason", errors);
  const baseSha = validateFullShaField(input, "baseSha", errors);
  const issuedAt = validateTimestampField(input, "issuedAt", errors);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      schemaVersion: HANDOFF_SCHEMA_VERSION,
      cycleId: cycleId as CycleId,
      task: task as string,
      reason: reason as string,
      baseSha: baseSha as GitSha,
      issuedAt: issuedAt as string,
    },
  };
}

export function validateFixerBuildReceipt(
  input: unknown,
): ValidationResult<FixerBuildReceipt> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["expected a plain object"] };
  }
  const errors: string[] = [];
  const required = [
    "schemaVersion",
    "cycleId",
    "branch",
    "worktreeDir",
    "baseSha",
    "candidateSha",
    "commitsVsMain",
    "cliExit",
    "status",
    "completedAt",
  ];
  checkRequired(input, required, errors);
  rejectUnexpected(input, required, errors);

  validateSchemaVersionField(input, errors);
  const cycleId = validateCycleIdField(input, errors);
  const branch = validateBranchField(input, cycleId, errors);
  const worktreeDir = validateNonEmptyStringField(input, "worktreeDir", errors);
  const baseSha = validateFullShaField(input, "baseSha", errors);
  const completedAt = validateTimestampField(input, "completedAt", errors);

  let candidateSha: string | null | undefined;
  if (Object.hasOwn(input, "candidateSha")) {
    const raw = input.candidateSha;
    if (raw === null) {
      candidateSha = null;
    } else if (typeof raw === "string" && FULL_SHA_RE.test(raw)) {
      candidateSha = raw;
    } else {
      errors.push("candidateSha: must be null or a 40-character lowercase hex SHA");
    }
  }

  let commitsVsMain: number | undefined;
  if (Object.hasOwn(input, "commitsVsMain")) {
    const raw = input.commitsVsMain;
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) {
      commitsVsMain = raw;
    } else {
      errors.push("commitsVsMain: must be a non-negative integer");
    }
  }

  let cliExit: number | null | undefined;
  if (Object.hasOwn(input, "cliExit")) {
    const raw = input.cliExit;
    if (raw === null || (typeof raw === "number" && Number.isInteger(raw))) {
      cliExit = raw;
    } else {
      errors.push("cliExit: must be null or an integer");
    }
  }

  let status: FixerBuildStatus | undefined;
  const hasStatus = Object.hasOwn(input, "status");
  const rawStatus = hasStatus ? input.status : undefined;
  if (hasStatus) {
    if (isFixerBuildStatus(rawStatus)) {
      status = rawStatus;
    } else {
      errors.push(
        'status: must be one of "built", "verification-failed", "cli-failed", "no-commits", "worktree-failed", "model-unavailable"',
      );
    }
  }

  if (status !== undefined) {
    if (status === "built" || status === "verification-failed") {
      if (candidateSha === null) {
        errors.push(`candidateSha: must be a full SHA when status is "${status}"`);
      }
      if (commitsVsMain !== undefined && commitsVsMain <= 0) {
        errors.push(`commitsVsMain: must be greater than 0 when status is "${status}"`);
      }
    } else {
      if (candidateSha !== null && candidateSha !== undefined) {
        errors.push(`candidateSha: must be null when status is "${status}"`);
      }
      if (status === "no-commits" && commitsVsMain !== undefined && commitsVsMain !== 0) {
        errors.push('commitsVsMain: must be 0 when status is "no-commits"');
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      schemaVersion: HANDOFF_SCHEMA_VERSION,
      cycleId: cycleId as CycleId,
      branch: branch as string,
      worktreeDir: worktreeDir as string,
      baseSha: baseSha as GitSha,
      candidateSha: candidateSha as GitSha | null,
      commitsVsMain: commitsVsMain as number,
      cliExit: cliExit as number | null,
      status: status as FixerBuildStatus,
      completedAt: completedAt as string,
    },
  };
}

export function validateVerifierReceipt(
  input: unknown,
): ValidationResult<VerifierReceipt> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["expected a plain object"] };
  }
  const errors: string[] = [];
  const required = [
    "schemaVersion",
    "cycleId",
    "branch",
    "baseSha",
    "candidateSha",
    "status",
    "checks",
    "verifiedAt",
  ];
  const allowed = [...required, "reason"];
  checkRequired(input, required, errors);
  rejectUnexpected(input, allowed, errors);

  validateSchemaVersionField(input, errors);
  const cycleId = validateCycleIdField(input, errors);
  const branch = validateBranchField(input, cycleId, errors);
  const baseSha = validateFullShaField(input, "baseSha", errors);
  const candidateSha = validateFullShaField(input, "candidateSha", errors);
  const verifiedAt = validateTimestampField(input, "verifiedAt", errors);

  let status: VerifierStatus | undefined;
  const hasStatus = Object.hasOwn(input, "status");
  const rawStatus = hasStatus ? input.status : undefined;
  if (hasStatus) {
    if (isVerifierStatus(rawStatus)) {
      status = rawStatus;
    } else {
      errors.push('status: must be one of "approved", "rejected"');
    }
  }

  let checks: VerificationCheck[] | undefined;
  const hasChecks = Object.hasOwn(input, "checks");
  const rawChecks = hasChecks ? input.checks : undefined;
  if (hasChecks) {
    if (!Array.isArray(rawChecks)) {
      errors.push("checks: must be an array");
    } else {
      const parsedChecks: VerificationCheck[] = [];
      const checksLength = rawChecks.length;
      for (let index = 0; index < checksLength; index++) {
        const rawCheck: unknown = rawChecks[index];
        const path = `checks[${index}]`;
        if (!isPlainObject(rawCheck)) {
          errors.push(`${path}: must be a plain object`);
          continue;
        }
        const checkErrors: string[] = [];
        const checkRequiredKeys = ["name", "status"];
        const checkAllowedKeys = ["name", "status", "detail"];
        checkRequired(rawCheck, checkRequiredKeys, checkErrors, `${path}.`);
        rejectUnexpected(rawCheck, checkAllowedKeys, checkErrors, `${path}.`);

        const hasName = Object.hasOwn(rawCheck, "name");
        const name = hasName ? rawCheck.name : undefined;
        if (hasName && !isNonEmptyString(name)) {
          checkErrors.push(`${path}.name: must be a non-empty string`);
        }
        const hasCheckStatus = Object.hasOwn(rawCheck, "status");
        const checkStatus = hasCheckStatus ? rawCheck.status : undefined;
        if (hasCheckStatus && !isCheckStatus(checkStatus)) {
          checkErrors.push(`${path}.status: must be one of "passed", "failed", "skipped"`);
        }
        const hasDetail = Object.hasOwn(rawCheck, "detail");
        const detail = hasDetail ? rawCheck.detail : undefined;
        if (hasDetail && typeof detail !== "string") {
          checkErrors.push(`${path}.detail: must be a string when present`);
        }

        if (checkErrors.length > 0) {
          errors.push(...checkErrors);
          continue;
        }
        const check: VerificationCheck = {
          name: name as string,
          status: checkStatus as VerificationCheck["status"],
        };
        if (hasDetail) {
          check.detail = detail as string;
        }
        parsedChecks.push(check);
      }
      checks = parsedChecks;
    }
  }

  const hasReason = Object.hasOwn(input, "reason");
  const rawReason = hasReason ? input.reason : undefined;
  let reason: string | undefined;
  if (hasReason) {
    if (isNonEmptyString(rawReason)) {
      reason = rawReason;
    } else {
      errors.push("reason: must be a non-empty string");
    }
  }
  if (status === "rejected" && !hasReason) {
    errors.push('reason: is required when status is "rejected"');
  }

  if (errors.length > 0) return { ok: false, errors };
  const value: VerifierReceipt = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: cycleId as CycleId,
    branch: branch as string,
    baseSha: baseSha as GitSha,
    candidateSha: candidateSha as GitSha,
    status: status as VerifierStatus,
    checks: checks as VerificationCheck[],
    verifiedAt: verifiedAt as string,
  };
  if (reason !== undefined) value.reason = reason;
  return { ok: true, value };
}

export function validateTriageToFixerPayload(
  input: unknown,
): ValidationResult<TriageToFixerPayload> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["expected a plain object"] };
  }
  const errors: string[] = [];
  const required = ["schemaVersion", "cycleId", "task", "baseSha"];
  const allowed = [...required, "reason"];
  checkRequired(input, required, errors);
  rejectUnexpected(input, allowed, errors);

  validateSchemaVersionField(input, errors);
  const cycleId = validateCycleIdField(input, errors);
  const task = validateNonEmptyStringField(input, "task", errors);
  const baseSha = validateFullShaField(input, "baseSha", errors);
  const reason = validateNonEmptyStringField(input, "reason", errors);

  if (errors.length > 0) return { ok: false, errors };
  const value: TriageToFixerPayload = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: cycleId as CycleId,
    task: task as string,
    baseSha: baseSha as GitSha,
  };
  if (reason !== undefined) value.reason = reason;
  return { ok: true, value };
}

export function validateFixerToVerifierPayload(
  input: unknown,
): ValidationResult<FixerToVerifierPayload> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["expected a plain object"] };
  }
  const errors: string[] = [];
  const required = ["schemaVersion", "cycleId", "branch", "baseSha", "candidateSha"];
  checkRequired(input, required, errors);
  rejectUnexpected(input, required, errors);

  validateSchemaVersionField(input, errors);
  const cycleId = validateCycleIdField(input, errors);
  const branch = validateBranchField(input, cycleId, errors);
  const baseSha = validateFullShaField(input, "baseSha", errors);
  const candidateSha = validateFullShaField(input, "candidateSha", errors);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      schemaVersion: HANDOFF_SCHEMA_VERSION,
      cycleId: cycleId as CycleId,
      branch: branch as string,
      baseSha: baseSha as GitSha,
      candidateSha: candidateSha as GitSha,
    },
  };
}

export interface CycleHandoffSnapshot {
  readonly cycleId: CycleId;
  readonly workOrder: DelegationWorkOrder | null;
  readonly buildReceipt: FixerBuildReceipt | null;
  readonly verifierReceipt: VerifierReceipt | null;
}

export interface CrewHandoffSnapshot {
  readonly maxEntries: number;
  readonly cycles: readonly CycleHandoffSnapshot[];
}

export interface CrewHandoffStore {
  putWorkOrder(input: unknown): void;
  getWorkOrder(cycleId: string): DelegationWorkOrder | undefined;
  putBuildReceipt(input: unknown): void;
  getBuildReceipt(cycleId: string): FixerBuildReceipt | undefined;
  putVerifierReceipt(input: unknown): void;
  getVerifierReceipt(cycleId: string): VerifierReceipt | undefined;
  snapshot(): CrewHandoffSnapshot;
}

interface CycleRecord {
  workOrder?: DelegationWorkOrder;
  buildReceipt?: FixerBuildReceipt;
  verifierReceipt?: VerifierReceipt;
}

function requireValid<T>(result: ValidationResult<T>, label: string): T {
  if (!result.ok) {
    throw new TypeError(`Invalid ${label}: ${result.errors.join("; ")}`);
  }
  return result.value;
}

function cloneRecord<T>(record: T): T {
  return structuredClone(record);
}

/**
 * Bounded in-memory authoritative store for validated handoff records.
 *
 * Eviction is simple FIFO insertion order: a cycle enters on its first put
 * (work order, build receipt, or verifier receipt) and keeps its original
 * insertion position on later puts. When a new cycle would exceed
 * `maxEntries`, the oldest inserted cycle is evicted regardless of which
 * records it holds, including a cycle holding only a verifier receipt.
 *
 * A cycle becomes immutable as soon as a verifier receipt exists for it;
 * subsequent puts for that cycle throw TypeError.
 */
export function createInMemoryHandoffStore(maxEntries = 40): CrewHandoffStore {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("maxEntries must be a positive integer");
  }

  const cycles = new Map<string, CycleRecord>();

  function ensureWritable(cycleId: string): void {
    const existing = cycles.get(cycleId);
    if (existing?.verifierReceipt !== undefined) {
      throw new TypeError(
        `Cycle ${cycleId} is immutable: a verifier receipt has already been stored`,
      );
    }
  }

  function recordFor(cycleId: string): CycleRecord {
    const existing = cycles.get(cycleId);
    if (existing !== undefined) return existing;
    while (cycles.size >= maxEntries) {
      const oldest = cycles.keys().next().value;
      if (oldest === undefined) break;
      cycles.delete(oldest);
    }
    const created: CycleRecord = {};
    cycles.set(cycleId, created);
    return created;
  }

  return {
    putWorkOrder(input: unknown): void {
      const workOrder = requireValid(
        validateDelegationWorkOrder(input),
        "DelegationWorkOrder",
      );
      ensureWritable(workOrder.cycleId);
      recordFor(workOrder.cycleId).workOrder = cloneRecord(workOrder);
    },

    getWorkOrder(cycleId: string): DelegationWorkOrder | undefined {
      const record = cycles.get(cycleId);
      return record?.workOrder === undefined ? undefined : cloneRecord(record.workOrder);
    },

    putBuildReceipt(input: unknown): void {
      const receipt = requireValid(validateFixerBuildReceipt(input), "FixerBuildReceipt");
      ensureWritable(receipt.cycleId);
      recordFor(receipt.cycleId).buildReceipt = cloneRecord(receipt);
    },

    getBuildReceipt(cycleId: string): FixerBuildReceipt | undefined {
      const record = cycles.get(cycleId);
      return record?.buildReceipt === undefined
        ? undefined
        : cloneRecord(record.buildReceipt);
    },

    putVerifierReceipt(input: unknown): void {
      const receipt = requireValid(validateVerifierReceipt(input), "VerifierReceipt");
      ensureWritable(receipt.cycleId);
      recordFor(receipt.cycleId).verifierReceipt = cloneRecord(receipt);
    },

    getVerifierReceipt(cycleId: string): VerifierReceipt | undefined {
      const record = cycles.get(cycleId);
      return record?.verifierReceipt === undefined
        ? undefined
        : cloneRecord(record.verifierReceipt);
    },

    snapshot(): CrewHandoffSnapshot {
      return {
        maxEntries,
        cycles: Array.from(cycles.entries()).map(([cycleId, record]) => ({
          cycleId,
          workOrder: record.workOrder === undefined ? null : cloneRecord(record.workOrder),
          buildReceipt:
            record.buildReceipt === undefined ? null : cloneRecord(record.buildReceipt),
          verifierReceipt:
            record.verifierReceipt === undefined
              ? null
              : cloneRecord(record.verifierReceipt),
        })),
      };
    },
  };
}
