import { tool } from "@future-agi/omega-core";
import type {
  JsonValue,
  OmegaAgentTool,
  ToolExecutionContext,
} from "@future-agi/omega-core";
import {
  BRANCH_PATTERN,
  CYCLE_ID_PATTERN,
  FULL_SHA_PATTERN,
  HANDOFF_SCHEMA_VERSION,
  validateVerifierReceipt,
} from "./handoff-contract.ts";
import type { CrewHandoffStore, VerifierReceipt } from "./handoff-contract.ts";
import type { SpawnImpl } from "./night-crew.ts";

const CYCLE_ID_RE = new RegExp(CYCLE_ID_PATTERN);
const FULL_SHA_RE = new RegExp(FULL_SHA_PATTERN);
const BRANCH_RE = new RegExp(BRANCH_PATTERN);
const GIT_TIMEOUT_MS = 30_000;
const CHANGED_FILE_LIST_LIMIT = 50;

export interface VerifierToolDeps {
  repoRoot: string;
  store: CrewHandoffStore;
  spawn?: SpawnImpl;
}

function requirePlainObject(input: unknown, toolName: string): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError(`${toolName} requires an object input`);
  }
  return input as Record<string, unknown>;
}

function requireField(
  obj: Record<string, unknown>,
  key: string,
  toolName: string,
  pattern?: RegExp,
): string {
  const value = obj[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${toolName}: ${key} must be a non-empty string`);
  }
  if (pattern !== undefined && !pattern.test(value)) {
    throw new TypeError(`${toolName}: ${key} has an invalid format`);
  }
  return value;
}

function succeeded(result: { status: number | null; error?: unknown }): boolean {
  return result.error === undefined && result.status === 0;
}

interface ParsedShortStat {
  filesChanged: number | null;
  insertions: number | null;
  deletions: number | null;
}

/** Parses `git diff --shortstat` output; absent components stay null (never invented). */
function parseShortStat(stdout: string): ParsedShortStat {
  const files = /(?:^|\D)(\d+) files? changed/.exec(stdout);
  const insertions = /(?:^|\D)(\d+) insertions?\(\+\)/.exec(stdout);
  const deletions = /(?:^|\D)(\d+) deletions?\(-\)/.exec(stdout);
  return {
    filesChanged: files === null ? null : Number(files[1]),
    insertions: insertions === null ? null : Number(insertions[1]),
    deletions: deletions === null ? null : Number(deletions[1]),
  };
}

/**
 * Verifier tools: read the authoritative store, re-check the candidate SHA with
 * read-only git queries, and record a contract-validated VerifierReceipt.
 */
export function createVerifierTools(deps: VerifierToolDeps): OmegaAgentTool[] {
  const spawn = deps.spawn;
  if (spawn === undefined) {
    throw new TypeError("createVerifierTools requires a spawn implementation");
  }

  const readStore = tool({
    name: "read_handoff_store",
    description:
      "Read the authoritative handoff store for a cycle: its DelegationWorkOrder, FixerBuildReceipt, and VerifierReceipt (null when absent). Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        cycleId: { type: "string", pattern: CYCLE_ID_PATTERN },
      },
      required: ["cycleId"],
      additionalProperties: false,
    },
    execute: async (input: unknown, _context: ToolExecutionContext): Promise<JsonValue> => {
      const obj = requirePlainObject(input, "read_handoff_store");
      const cycleId = requireField(obj, "cycleId", "read_handoff_store", CYCLE_ID_RE);
      const snapshot = {
        cycleId,
        workOrder: deps.store.getWorkOrder(cycleId) ?? null,
        buildReceipt: deps.store.getBuildReceipt(cycleId) ?? null,
        verifierReceipt: deps.store.getVerifierReceipt(cycleId) ?? null,
      };
      return snapshot as unknown as JsonValue;
    },
  }) as OmegaAgentTool;

  const checkCandidate = tool({
    name: "check_candidate_sha",
    description:
      "Re-check the candidate SHA with read-only git queries: does the night/<cycleId> branch exist, does its head equal candidateSha, is candidateSha a commit, and does it descend from baseSha? Does not mutate the repository.",
    inputSchema: {
      type: "object",
      properties: {
        cycleId: { type: "string", pattern: CYCLE_ID_PATTERN },
        baseSha: { type: "string", pattern: FULL_SHA_PATTERN },
        candidateSha: { type: "string", pattern: FULL_SHA_PATTERN },
      },
      required: ["cycleId", "baseSha", "candidateSha"],
      additionalProperties: false,
    },
    execute: async (input: unknown, _context: ToolExecutionContext): Promise<JsonValue> => {
      const obj = requirePlainObject(input, "check_candidate_sha");
      const cycleId = requireField(obj, "cycleId", "check_candidate_sha", CYCLE_ID_RE);
      const baseSha = requireField(obj, "baseSha", "check_candidate_sha", FULL_SHA_RE);
      const candidateSha = requireField(
        obj,
        "candidateSha",
        "check_candidate_sha",
        FULL_SHA_RE,
      );
      const branch = `night/${cycleId}`;
      if (!BRANCH_RE.test(branch)) {
        throw new TypeError("check_candidate_sha: derived branch has an invalid format");
      }

      const headResult = spawn("git", ["rev-parse", "--verify", branch], {
        cwd: deps.repoRoot,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      const branchExists = succeeded(headResult);
      const rawHead = headResult.stdout.trim();
      const branchHeadSha = branchExists && FULL_SHA_RE.test(rawHead) ? rawHead : null;

      const typeResult = spawn("git", ["cat-file", "-t", candidateSha], {
        cwd: deps.repoRoot,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      const candidateIsCommit =
        succeeded(typeResult) && typeResult.stdout.trim() === "commit";

      const ancestryResult = spawn(
        "git",
        ["merge-base", "--is-ancestor", baseSha, candidateSha],
        { cwd: deps.repoRoot, timeoutMs: GIT_TIMEOUT_MS },
      );
      const descendsFromBase = succeeded(ancestryResult);

      return {
        cycleId,
        branch,
        baseSha,
        candidateSha,
        branchExists,
        branchHeadSha,
        branchMatchesCandidate: branchHeadSha === candidateSha,
        candidateIsCommit,
        descendsFromBase,
        differsFromBase: candidateSha !== baseSha,
      } as unknown as JsonValue;
    },
  }) as OmegaAgentTool;

  const checkDiffScope = tool({
    name: "check_diff_scope",
    description:
      "Inspect the candidate diff scope with read-only git queries: runs `git diff --shortstat baseSha...candidateSha` and `git diff --name-only baseSha...candidateSha`, returning the file count, insertions/deletions (null when git omits them), and the changed-file list (bounded, with an honest truncation note). Does not mutate the repository.",
    inputSchema: {
      type: "object",
      properties: {
        baseSha: { type: "string", pattern: FULL_SHA_PATTERN },
        candidateSha: { type: "string", pattern: FULL_SHA_PATTERN },
      },
      required: ["baseSha", "candidateSha"],
      additionalProperties: false,
    },
    execute: async (input: unknown, _context: ToolExecutionContext): Promise<JsonValue> => {
      const obj = requirePlainObject(input, "check_diff_scope");
      const baseSha = requireField(obj, "baseSha", "check_diff_scope", FULL_SHA_RE);
      const candidateSha = requireField(
        obj,
        "candidateSha",
        "check_diff_scope",
        FULL_SHA_RE,
      );
      const range = `${baseSha}...${candidateSha}`;

      const shortstatResult = spawn("git", ["diff", "--shortstat", range], {
        cwd: deps.repoRoot,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      const nameOnlyResult = spawn("git", ["diff", "--name-only", range], {
        cwd: deps.repoRoot,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      const shortstatOk = succeeded(shortstatResult);
      const nameOnlyOk = succeeded(nameOnlyResult);

      const shortstat: ParsedShortStat = shortstatOk
        ? parseShortStat(shortstatResult.stdout)
        : { filesChanged: null, insertions: null, deletions: null };
      const allChangedFiles = nameOnlyOk
        ? nameOnlyResult.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
        : [];
      const changedFilesTotal = nameOnlyOk ? allChangedFiles.length : null;
      const changedFiles = allChangedFiles.slice(0, CHANGED_FILE_LIST_LIMIT);
      const changedFilesTruncated =
        changedFilesTotal !== null && changedFilesTotal > changedFiles.length;
      const filesChanged =
        shortstat.filesChanged ?? (changedFilesTotal === null ? null : changedFilesTotal);

      return {
        baseSha,
        candidateSha,
        range,
        diffAvailable: shortstatOk && nameOnlyOk,
        filesChanged,
        insertions: shortstat.insertions,
        deletions: shortstat.deletions,
        changedFiles,
        changedFilesTotal,
        changedFilesTruncated,
        truncationNote: changedFilesTruncated
          ? `changed file list truncated: showing first ${changedFiles.length} of ${changedFilesTotal} files`
          : null,
      } as unknown as JsonValue;
    },
  }) as OmegaAgentTool;

  const recordReceipt = tool({
    name: "record_verifier_receipt",
    description:
      "Validate and store the VerifierReceipt for a cycle through the handoff contract. Approved receipts require a matching stored work order and a `built` FixerBuildReceipt for the same branch/baseSha/candidateSha. Rejected receipts require a non-empty reason. Once stored, the cycle is immutable.",
    inputSchema: {
      type: "object",
      properties: {
        cycleId: { type: "string", pattern: CYCLE_ID_PATTERN },
        branch: { type: "string", pattern: BRANCH_PATTERN },
        baseSha: { type: "string", pattern: FULL_SHA_PATTERN },
        candidateSha: { type: "string", pattern: FULL_SHA_PATTERN },
        status: { type: "string", enum: ["approved", "rejected"] },
        checks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", minLength: 1 },
              status: { type: "string", enum: ["passed", "failed", "skipped"] },
              detail: { type: "string" },
            },
            required: ["name", "status"],
            additionalProperties: false,
          },
        },
        reason: { type: "string", minLength: 1 },
      },
      required: ["cycleId", "branch", "baseSha", "candidateSha", "status", "checks"],
      additionalProperties: false,
    },
    execute: async (input: unknown, _context: ToolExecutionContext): Promise<JsonValue> => {
      const obj = requirePlainObject(input, "record_verifier_receipt");
      // The runtime passes transport keys such as `callId` inside the execute
      // snapshot (see pinned reference pitfall 2): whitelist only schema fields.
      const candidate: Record<string, unknown> = {
        schemaVersion: HANDOFF_SCHEMA_VERSION,
        verifiedAt: new Date().toISOString(),
      };
      for (const key of ["cycleId", "branch", "baseSha", "candidateSha", "status", "reason"]) {
        if (Object.hasOwn(obj, key)) candidate[key] = obj[key];
      }
      if (Array.isArray(obj.checks)) {
        candidate.checks = obj.checks.map((rawCheck: unknown) => {
          if (typeof rawCheck !== "object" || rawCheck === null || Array.isArray(rawCheck)) {
            return rawCheck;
          }
          const check = rawCheck as Record<string, unknown>;
          const clean: Record<string, unknown> = {};
          for (const key of ["name", "status", "detail"]) {
            if (Object.hasOwn(check, key)) clean[key] = check[key];
          }
          return clean;
        });
      } else if (Object.hasOwn(obj, "checks")) {
        candidate.checks = obj.checks;
      }
      const validation = validateVerifierReceipt(candidate);
      if (!validation.ok) {
        throw new TypeError(
          `invalid VerifierReceipt: ${validation.errors.join("; ")}`,
        );
      }
      const receipt = validation.value;

      if (receipt.status === "approved") {
        const errors: string[] = [];
        const workOrder = deps.store.getWorkOrder(receipt.cycleId);
        const buildReceipt = deps.store.getBuildReceipt(receipt.cycleId);
        if (workOrder === undefined) {
          errors.push("no DelegationWorkOrder is stored for this cycle");
        } else if (workOrder.baseSha !== receipt.baseSha) {
          errors.push("work order baseSha does not match receipt baseSha");
        }
        if (buildReceipt === undefined) {
          errors.push("no FixerBuildReceipt is stored for this cycle");
        } else {
          if (buildReceipt.status !== "built") {
            errors.push(
              `build receipt status is "${buildReceipt.status}", not "built"`,
            );
          }
          if (buildReceipt.branch !== receipt.branch) {
            errors.push("build receipt branch does not match receipt branch");
          }
          if (buildReceipt.baseSha !== receipt.baseSha) {
            errors.push("build receipt baseSha does not match receipt baseSha");
          }
          if (buildReceipt.candidateSha !== receipt.candidateSha) {
            errors.push("build receipt candidateSha does not match receipt candidateSha");
          }
        }
        if (errors.length > 0) {
          throw new TypeError(
            `cannot approve cycle ${receipt.cycleId}: ${errors.join("; ")}`,
          );
        }
      }

      deps.store.putVerifierReceipt(receipt);
      const stored: VerifierReceipt = deps.store.getVerifierReceipt(receipt.cycleId) as VerifierReceipt;
      return stored as unknown as JsonValue;
    },
  }) as OmegaAgentTool;

  return [readStore, checkCandidate, checkDiffScope, recordReceipt];
}
