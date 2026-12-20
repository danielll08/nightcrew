import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@future-agi/omega-core";
import type {
  JsonValue,
  OmegaAgentTool,
  ToolExecutionContext,
} from "@future-agi/omega-core";
import {
  HANDOFF_SCHEMA_VERSION,
  validateTriageToFixerPayload,
} from "./handoff-contract.ts";
import type {
  CrewHandoffStore,
  FixerBuildReceipt,
  FixerBuildStatus,
  GitSha,
  TriageToFixerPayload,
} from "./handoff-contract.ts";
import type { SpawnImpl, SpawnResult } from "./night-crew.ts";

export const DEFAULT_MAX_BUILD_MS = 600_000;
export const VERIFY_TIMEOUT_MS = 300_000;
const GIT_SETUP_TIMEOUT_MS = 30_000;
const FULL_SHA_RE = /^[0-9a-f]{40}$/;

/**
 * Production defaults matching today's `CODING_CLI` / `CODING_CLI_ARGS`
 * delegation in `ops/night-loop.ts`.
 */
export const DEFAULT_CLI_ARGS_TEMPLATE: readonly string[] = [
  "--cd",
  "{{worktreeDir}}",
  "--access",
  "auto",
  "--mode",
  "build",
  "--format",
  "result-json",
  "--prompt",
  "{{task}}",
  "--prompt-permission-mode",
  "fail-on-ask",
  "--shell-sandbox",
  "required",
  "--timeout",
  "540",
  "--max-model-requests",
  "40",
];

const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LANG",
  "LC_ALL",
  "NODE_PATH",
  "NIGHT_MAX_DELEGATIONS",
  "NIGHT_SHIFT_HOURS",
  "CODING_CLI",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "NIGHT_RUNS_DIR",
  "NIGHT_STATE_DIR",
  "SONAR_TOKEN",
] as const;

function buildSafeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** Safe-env synchronous spawn used in production; tests inject `spawnImpl`. */
export const defaultSpawnImpl: SpawnImpl = (
  command: string,
  args: readonly string[],
  options,
): SpawnResult => {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    env: buildSafeEnv(),
    encoding: "utf8",
    timeout: options.timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    error: result.error,
  };
};

/** Resolves the production CLI args template from env or the loop default. */
export function defaultCliArgsTemplate(): readonly string[] {
  const raw = process.env.CODING_CLI_ARGS;
  if (!raw) return DEFAULT_CLI_ARGS_TEMPLATE;
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    throw new TypeError("CODING_CLI_ARGS must be a JSON array of strings");
  }
  return parsed;
}

/** Extracted verbatim from ops/night-loop.ts's buildDelegationPrompt. */
export function buildDelegationPrompt(task: string): string {
  return `1. You are in an isolated git worktree of the nightcrew repo on a branch that already exists.
2. FIRST run \`npm install\` (needed for tests; node_modules is not present).
3. Implement this task: ${task}
4. Make the smallest correct change. Do not refactor unrelated code. Do not touch files under runs/.
5. Run \`npm test\` and make sure all tests pass before finishing; fix what you broke if they fail.
6. Commit your changes with a conventional commit message. A single complete commit is fine, do not wait until the very end of the session. Do not push.`;
}

export interface FixerBuildDeps {
  repoRoot: string;
  store: CrewHandoffStore;
  spawn?: SpawnImpl;
  cliCommand?: string;
  cliArgs?: readonly string[];
  worktreeRoot?: string;
  maxBuildMs?: number;
}

interface ResolvedDeps {
  repoRoot: string;
  store: CrewHandoffStore;
  spawn: SpawnImpl;
  cliCommand: string;
  cliArgs: readonly string[];
  worktreeRoot: string;
  maxBuildMs: number;
}

function resolveDeps(deps: FixerBuildDeps): ResolvedDeps {
  return {
    repoRoot: deps.repoRoot,
    store: deps.store,
    spawn: deps.spawn ?? defaultSpawnImpl,
    cliCommand: deps.cliCommand ?? (process.env.CODING_CLI || "echo"),
    cliArgs: deps.cliArgs ?? defaultCliArgsTemplate(),
    worktreeRoot: deps.worktreeRoot ?? tmpdir(),
    maxBuildMs: deps.maxBuildMs ?? DEFAULT_MAX_BUILD_MS,
  };
}

function succeeded(result: SpawnResult): boolean {
  return result.error === undefined && result.status === 0;
}

function processCliArgs(
  template: readonly string[],
  worktreeDir: string,
  task: string,
): string[] {
  const prompt = buildDelegationPrompt(task);
  return template.map((arg) =>
    arg.replaceAll("{{worktreeDir}}", worktreeDir).replaceAll("{{task}}", prompt),
  );
}

function commitsVsMain(deps: ResolvedDeps, cycleId: string): number {
  const result = deps.spawn(
    "git",
    ["rev-list", "--count", `main..night/${cycleId}`],
    { cwd: deps.repoRoot, timeoutMs: GIT_SETUP_TIMEOUT_MS },
  );
  if (!succeeded(result)) return 0;
  const parsed = Number.parseInt(result.stdout.trim(), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function candidateShaOf(deps: ResolvedDeps, branch: string): GitSha | null {
  const result = deps.spawn("git", ["rev-parse", branch], {
    cwd: deps.repoRoot,
    timeoutMs: GIT_SETUP_TIMEOUT_MS,
  });
  if (!succeeded(result)) return null;
  const sha = result.stdout.trim();
  return FULL_SHA_RE.test(sha) ? (sha as GitSha) : null;
}

interface ReceiptFields {
  status: FixerBuildStatus;
  worktreeDir: string;
  baseSha: GitSha;
  candidateSha: GitSha | null;
  commitsVsMain: number;
  cliExit: number | null;
}

function buildReceipt(cycleId: string, fields: ReceiptFields): FixerBuildReceipt {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId,
    branch: `night/${cycleId}`,
    worktreeDir: fields.worktreeDir,
    baseSha: fields.baseSha,
    candidateSha: fields.candidateSha,
    commitsVsMain: fields.commitsVsMain,
    cliExit: fields.cliExit,
    status: fields.status,
    completedAt: new Date().toISOString(),
  };
}

/**
 * Extracted delegation logic from ops/night-loop.ts: set up the
 * `night/<cycleId>` worktree, spawn the coding CLI under the build timeout,
 * then map the outcome to an honest FixerBuildReceipt.
 *
 * Unlike the loop's deferred verification, a worktree without installed deps
 * fails verification here, matching merge-guard's honesty rule: `built` only
 * after commit presence and a green `npm test` in the worktree.
 */
export function runFixerBuild(
  payload: TriageToFixerPayload,
  inputDeps: FixerBuildDeps,
): FixerBuildReceipt {
  const deps = resolveDeps(inputDeps);
  const cycleId = payload.cycleId;
  const branch = `night/${cycleId}`;
  const worktreeDir = join(deps.worktreeRoot, `nightcrew-wt-${cycleId}`);

  deps.spawn("git", ["worktree", "remove", "--force", worktreeDir], {
    cwd: deps.repoRoot,
    timeoutMs: GIT_SETUP_TIMEOUT_MS,
  });
  if (existsSync(worktreeDir)) rmSync(worktreeDir, { recursive: true, force: true });

  const addedNew = deps.spawn(
    "git",
    ["worktree", "add", worktreeDir, "-b", branch, payload.baseSha],
    { cwd: deps.repoRoot, timeoutMs: GIT_SETUP_TIMEOUT_MS },
  );
  if (!succeeded(addedNew)) {
    const addedExisting = deps.spawn("git", ["worktree", "add", worktreeDir, branch], {
      cwd: deps.repoRoot,
      timeoutMs: GIT_SETUP_TIMEOUT_MS,
    });
    if (!succeeded(addedExisting)) {
      return buildReceipt(cycleId, {
        status: "worktree-failed",
        worktreeDir,
        baseSha: payload.baseSha,
        candidateSha: null,
        commitsVsMain: 0,
        cliExit: null,
      });
    }
  }

  const cli = deps.spawn(
    deps.cliCommand,
    processCliArgs(deps.cliArgs, worktreeDir, payload.task),
    { cwd: worktreeDir, timeoutMs: deps.maxBuildMs },
  );
  const commits = commitsVsMain(deps, cycleId);

  if (!succeeded(cli)) {
    return buildReceipt(cycleId, {
      status: "cli-failed",
      worktreeDir,
      baseSha: payload.baseSha,
      candidateSha: null,
      commitsVsMain: commits,
      cliExit: cli.status,
    });
  }
  if (commits === 0) {
    return buildReceipt(cycleId, {
      status: "no-commits",
      worktreeDir,
      baseSha: payload.baseSha,
      candidateSha: null,
      commitsVsMain: 0,
      cliExit: cli.status,
    });
  }

  const candidateSha = candidateShaOf(deps, branch);
  if (candidateSha === null) {
    return buildReceipt(cycleId, {
      status: "cli-failed",
      worktreeDir,
      baseSha: payload.baseSha,
      candidateSha: null,
      commitsVsMain: commits,
      cliExit: cli.status,
    });
  }

  const hasNodeModules = existsSync(join(worktreeDir, "node_modules"));
  let verifyPassed = false;
  if (hasNodeModules) {
    const verify = deps.spawn("npm", ["test"], {
      cwd: worktreeDir,
      timeoutMs: VERIFY_TIMEOUT_MS,
    });
    verifyPassed = succeeded(verify);
  }

  return buildReceipt(cycleId, {
    status: verifyPassed ? "built" : "verification-failed",
    worktreeDir,
    baseSha: payload.baseSha,
    candidateSha,
    commitsVsMain: commits,
    cliExit: cli.status,
  });
}

/**
 * Fixer tool: validates the triager's payload against the handoff contract,
 * builds in a fresh worktree, records the validated FixerBuildReceipt in the
 * store, and returns that receipt to the model.
 */
export function createFixerBuildTool(deps: FixerBuildDeps): OmegaAgentTool {
  return tool({
    name: "spawn_coding_cli",
    description:
      "Create the night/<cycleId> worktree, run the coding CLI under the build timeout, verify with npm test when commits exist, and record a FixerBuildReceipt in the authoritative store. Pass cycleId, task, and baseSha copied verbatim from the triager's Handoff payload. Returns the receipt; hand off to the verifier ONLY when status is 'built'.",
    inputSchema: {
      type: "object",
      properties: {
        cycleId: { type: "string", pattern: "^cyc-\\d{8}-\\d{3,}$" },
        task: { type: "string", minLength: 1 },
        baseSha: { type: "string", pattern: "^[0-9a-f]{40}$" },
      },
      required: ["cycleId", "task", "baseSha"],
      additionalProperties: false,
    },
    execute: async (input: unknown, _context: ToolExecutionContext): Promise<JsonValue> => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new TypeError("spawn_coding_cli requires an object payload");
      }
      const raw = input as Record<string, unknown>;
      // The runtime passes transport keys such as `callId` inside the execute
      // snapshot (see pinned reference pitfall 2): whitelist only schema fields.
      const candidate: Record<string, unknown> = {
        schemaVersion: HANDOFF_SCHEMA_VERSION,
      };
      for (const key of ["cycleId", "task", "baseSha", "reason"]) {
        if (Object.hasOwn(raw, key)) candidate[key] = raw[key];
      }
      const validation = validateTriageToFixerPayload(candidate);
      if (!validation.ok) {
        throw new TypeError(
          `invalid triage->fixer payload: ${validation.errors.join("; ")}`,
        );
      }
      const payload = validation.value;
      const receipt = runFixerBuild(payload, deps);
      deps.store.putBuildReceipt(receipt);
      return receipt as unknown as JsonValue;
    },
  }) as OmegaAgentTool;
}
