import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInMemoryHandoffStore,
  HANDOFF_SCHEMA_VERSION,
  validateFixerBuildReceipt,
} from "./handoff-contract.ts";
import type { TriageToFixerPayload } from "./handoff-contract.ts";
import {
  createFixerBuildTool,
  DEFAULT_CLI_ARGS_TEMPLATE,
  runFixerBuild,
  VERIFY_TIMEOUT_MS,
} from "./fixer-build.ts";
import type { FixerBuildDeps } from "./fixer-build.ts";
import type { SpawnImpl, SpawnOptions, SpawnResult } from "./night-crew.ts";

const CYCLE_ID = "cyc-20251220-001";
const BASE_SHA = "a".repeat(40);
const CANDIDATE_SHA = "b".repeat(40);

function payload(overrides: Partial<TriageToFixerPayload> = {}): TriageToFixerPayload {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    task: "Fix typescript:S100 in crew/example.ts:12",
    baseSha: BASE_SHA,
    ...overrides,
  };
}

interface FakeCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

type FakeHandler = (call: FakeCall) => Partial<SpawnResult> | undefined;

function fakeSpawn(handler: FakeHandler): {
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

function withTempWorktreeRoot(run: (worktreeRoot: string) => void): void {
  const worktreeRoot = mkdtempSync(join(tmpdir(), "nightcrew-fixer-test-"));
  try {
    run(worktreeRoot);
  } finally {
    rmSync(worktreeRoot, { recursive: true, force: true });
  }
}

function baseDeps(
  spawn: SpawnImpl,
  worktreeRoot: string,
  overrides: Partial<FixerBuildDeps> = {},
): FixerBuildDeps {
  return {
    repoRoot: "/repo",
    store: createInMemoryHandoffStore(),
    spawn,
    cliCommand: "fake-cli",
    cliArgs: ["--cd", "{{worktreeDir}}", "--prompt", "{{task}}"],
    worktreeRoot,
    maxBuildMs: 60_000,
    ...overrides,
  };
}

test("fixer build: built when commits exist and npm test passes", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const worktreeDir = join(worktreeRoot, `nightcrew-wt-${CYCLE_ID}`);
    const { spawn, calls } = fakeSpawn((call) => {
      if (call.command === "fake-cli") {
        mkdirSync(join(call.options.cwd as string, "node_modules"), { recursive: true });
        return { status: 0, stdout: "built ok" };
      }
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "2\n" };
      }
      if (call.command === "git" && call.args[0] === "rev-parse") {
        return { status: 0, stdout: `${CANDIDATE_SHA}\n` };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "built");
    assert.equal(receipt.candidateSha, CANDIDATE_SHA);
    assert.equal(receipt.commitsVsMain, 2);
    assert.equal(receipt.cliExit, 0);
    assert.equal(receipt.branch, `night/${CYCLE_ID}`);
    assert.equal(receipt.worktreeDir, worktreeDir);
    assert.equal(receipt.baseSha, BASE_SHA);
    assert.equal(validateFixerBuildReceipt(receipt).ok, true);

    const worktreeAdd = calls.find(
      (call) => call.command === "git" && call.args[0] === "worktree" && call.args[1] === "add",
    );
    assert.ok(worktreeAdd);
    assert.deepEqual(
      worktreeAdd.args.slice(0, 6),
      ["worktree", "add", worktreeDir, "-b", `night/${CYCLE_ID}`, BASE_SHA],
    );
    const cliCall = calls.find((call) => call.command === "fake-cli");
    assert.ok(cliCall);
    assert.equal(cliCall.options.cwd, worktreeDir);
    assert.equal(cliCall.options.timeoutMs, 60_000);
    assert.equal(cliCall.args[0], "--cd");
    assert.equal(cliCall.args[1], worktreeDir);
    assert.ok(cliCall.args[3].includes(payload().task));
    const npmCall = calls.find((call) => call.command === "npm");
    assert.ok(npmCall);
    assert.deepEqual(npmCall.args, ["test"]);
    assert.equal(npmCall.options.timeoutMs, VERIFY_TIMEOUT_MS);
  });
});

test("fixer build: verification-failed when commits exist but npm test fails", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const { spawn } = fakeSpawn((call) => {
      if (call.command === "fake-cli") {
        mkdirSync(join(call.options.cwd as string, "node_modules"), { recursive: true });
        return { status: 0 };
      }
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "1\n" };
      }
      if (call.command === "git" && call.args[0] === "rev-parse") {
        return { status: 0, stdout: CANDIDATE_SHA };
      }
      if (call.command === "npm") {
        return { status: 1, stdout: "1 failing" };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "verification-failed");
    assert.equal(receipt.candidateSha, CANDIDATE_SHA);
    assert.equal(receipt.commitsVsMain, 1);
    assert.equal(receipt.cliExit, 0);
    assert.equal(validateFixerBuildReceipt(receipt).ok, true);
  });
});

test("fixer build: verification-failed when worktree deps are not installed", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const { spawn, calls } = fakeSpawn((call) => {
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "3\n" };
      }
      if (call.command === "git" && call.args[0] === "rev-parse") {
        return { status: 0, stdout: CANDIDATE_SHA };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "verification-failed");
    assert.equal(receipt.candidateSha, CANDIDATE_SHA);
    assert.equal(receipt.commitsVsMain, 3);
    assert.equal(
      calls.some((call) => call.command === "npm"),
      false,
      "npm test must not run without node_modules",
    );
  });
});

test("fixer build: cli-failed when CLI exits non-zero", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const { spawn } = fakeSpawn((call) => {
      if (call.command === "fake-cli") return { status: 2, stderr: "boom" };
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "0\n" };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "cli-failed");
    assert.equal(receipt.candidateSha, null);
    assert.equal(receipt.cliExit, 2);
    assert.equal(receipt.commitsVsMain, 0);
    assert.equal(validateFixerBuildReceipt(receipt).ok, true);
  });
});

test("fixer build: cli-failed when CLI spawn errors or times out", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const timeoutError = Object.assign(new Error("spawnSync fake-cli ETIMEDOUT"), {
      code: "ETIMEDOUT",
    });
    const { spawn } = fakeSpawn((call) => {
      if (call.command === "fake-cli") return { status: null, error: timeoutError };
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "0\n" };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "cli-failed");
    assert.equal(receipt.cliExit, null);
    assert.equal(receipt.candidateSha, null);
    assert.equal(validateFixerBuildReceipt(receipt).ok, true);
  });
});

test("fixer build: no-commits when CLI exits 0 without commits", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const { spawn, calls } = fakeSpawn((call) => {
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "0\n" };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "no-commits");
    assert.equal(receipt.candidateSha, null);
    assert.equal(receipt.cliExit, 0);
    assert.equal(receipt.commitsVsMain, 0);
    assert.equal(calls.some((call) => call.command === "npm"), false);
    assert.equal(validateFixerBuildReceipt(receipt).ok, true);
  });
});

test("fixer build: worktree-failed when branch/worktree cannot be created", () => {
  withTempWorktreeRoot((worktreeRoot) => {
    const { spawn, calls } = fakeSpawn((call) => {
      if (call.command === "git" && call.args[0] === "worktree" && call.args[1] === "add") {
        return { status: 128, stderr: "fatal: already exists" };
      }
      return {};
    });
    const receipt = runFixerBuild(payload(), baseDeps(spawn, worktreeRoot));
    assert.equal(receipt.status, "worktree-failed");
    assert.equal(receipt.candidateSha, null);
    assert.equal(receipt.commitsVsMain, 0);
    assert.equal(receipt.cliExit, null);
    assert.equal(calls.some((call) => call.command === "fake-cli"), false);
    assert.equal(validateFixerBuildReceipt(receipt).ok, true);
  });
});

test("fixer build tool: validates payload, records receipt, rejects malformed input", async () => {
  await withTempWorktreeRootAsync(async (worktreeRoot) => {
    const store = createInMemoryHandoffStore();
    const { spawn } = fakeSpawn((call) => {
      if (call.command === "fake-cli") {
        mkdirSync(join(call.options.cwd as string, "node_modules"), { recursive: true });
        return { status: 0 };
      }
      if (call.command === "git" && call.args[0] === "rev-list") {
        return { status: 0, stdout: "1\n" };
      }
      if (call.command === "git" && call.args[0] === "rev-parse") {
        return { status: 0, stdout: CANDIDATE_SHA };
      }
      return {};
    });
    const tool = createFixerBuildTool(baseDeps(spawn, worktreeRoot, { store }));
    const result = (await tool.execute(
      { cycleId: CYCLE_ID, task: payload().task, baseSha: BASE_SHA },
      {},
    )) as Record<string, unknown>;
    assert.equal(result.status, "built");
    const stored = store.getBuildReceipt(CYCLE_ID);
    assert.ok(stored);
    assert.equal(stored.candidateSha, CANDIDATE_SHA);
    assert.equal(stored.status, "built");

    await assert.rejects(
      () =>
        tool.execute(
          { cycleId: "not-a-cycle", task: payload().task, baseSha: BASE_SHA },
          {},
        ),
      /invalid triage->fixer payload/,
    );
    await assert.rejects(
      () =>
        tool.execute(
          { cycleId: CYCLE_ID, task: payload().task, baseSha: "short" },
          {},
        ),
      /invalid triage->fixer payload/,
    );
  });
});

test("fixer build defaults: CLI args template matches today's loop defaults", () => {
  const prompt = "TASK TEXT";
  assert.ok(DEFAULT_CLI_ARGS_TEMPLATE.includes("{{worktreeDir}}"));
  assert.ok(DEFAULT_CLI_ARGS_TEMPLATE.includes("{{task}}"));
  assert.equal(DEFAULT_CLI_ARGS_TEMPLATE.join(" ").includes(prompt), false);
});

async function withTempWorktreeRootAsync(run: (worktreeRoot: string) => Promise<void>) {
  const worktreeRoot = mkdtempSync(join(tmpdir(), "nightcrew-fixer-test-"));
  try {
    await run(worktreeRoot);
  } finally {
    rmSync(worktreeRoot, { recursive: true, force: true });
  }
}
