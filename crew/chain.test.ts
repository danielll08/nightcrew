import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInMemoryHandoffStore,
  HANDOFF_SCHEMA_VERSION,
  validateFixerToVerifierPayload,
  validateTriageToFixerPayload,
} from "./handoff-contract.ts";
import { createNightCrewOmega } from "./night-crew.ts";
import type { SpawnImpl, SpawnOptions, SpawnResult } from "./night-crew.ts";
import {
  extractHandoffPayload,
  messageText,
  ScriptedModelProvider,
  SMOKE_BASE_SHA,
  SMOKE_CANDIDATE_SHA,
  SMOKE_CYCLE_ID,
  toolMessages,
  triagePayload,
} from "./crew-test-helpers.ts";
import type { ScriptedResponder } from "./crew-test-helpers.ts";

interface FakeCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function fakeChainSpawn(options?: { verifyStatus?: number }): {
  spawn: SpawnImpl;
  calls: FakeCall[];
} {
  const verifyStatus = options?.verifyStatus ?? 0;
  const calls: FakeCall[] = [];
  const spawn: SpawnImpl = (command, args, spawnOptions) => {
    const call: FakeCall = { command, args: [...args], options: spawnOptions };
    calls.push(call);
    let result: Partial<SpawnResult> = {};
    if (command === "fake-cli") {
      mkdirSync(join(spawnOptions.cwd as string, "node_modules"), { recursive: true });
      result = { status: 0, stdout: "coding cli finished" };
    } else if (command === "npm" && args[0] === "test") {
      result = { status: verifyStatus, stdout: verifyStatus === 0 ? "ok" : "tests failed" };
    } else if (command === "git") {
      const sub = args[0];
      if (sub === "worktree") {
        result = { status: 0 };
      } else if (sub === "rev-list" && args[1] === "--count") {
        result = { status: 0, stdout: "1\n" };
      } else if (sub === "rev-parse" && args[1] === "--verify") {
        result = { status: 0, stdout: `${SMOKE_CANDIDATE_SHA}\n` };
      } else if (sub === "rev-parse") {
        result = { status: 0, stdout: `${SMOKE_CANDIDATE_SHA}\n` };
      } else if (sub === "cat-file" && args[1] === "-t") {
        result = { status: 0, stdout: "commit\n" };
      } else if (sub === "merge-base" && args[1] === "--is-ancestor") {
        result = { status: 0 };
      } else if (sub === "diff" && args[1] === "--shortstat") {
        result = { status: 0, stdout: " 2 files changed, 5 insertions(+), 3 deletions(-)\n" };
      } else if (sub === "diff" && args[1] === "--name-only") {
        result = { status: 0, stdout: "crew/agents.ts\ncrew/verifier-tools.ts\n" };
      } else {
        result = { status: 1, stderr: `unexpected git subcommand: ${String(sub)}` };
      }
    }
    return {
      status: result.status === undefined ? 0 : result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  };
  return { spawn, calls };
}

function extractCandidateFromToolMessages(request: Parameters<ScriptedResponder>[0]): string {
  const text = toolMessages(request).map(messageText).join("\n");
  const match = /"candidateSha"\s*:\s*"([0-9a-f]{40})"/.exec(text);
  assert.ok(match, `expected a build receipt in tool messages, got: ${text}`);
  return match[1];
}

function extractDiffScopeDetail(request: Parameters<ScriptedResponder>[0]): string {
  const text = toolMessages(request).map(messageText).join("\n");
  const filesChanged = /"filesChanged"\s*:\s*(\d+)/.exec(text);
  const insertions = /"insertions"\s*:\s*(\d+)/.exec(text);
  const deletions = /"deletions"\s*:\s*(\d+)/.exec(text);
  const changedFiles = /"changedFiles"\s*:\s*\[([^\]]*)\]/.exec(text);
  assert.ok(
    filesChanged && insertions && deletions && changedFiles,
    `expected check_diff_scope tool result, got: ${text}`,
  );
  const files = changedFiles[1]
    .split(",")
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter((entry) => entry.length > 0);
  return `${filesChanged[1]} files changed, +${insertions[1]}/-${deletions[1]}: ${files.join(", ")}`;
}

/**
 * Deterministic scripted provider for the full triager -> fixer -> verifier
 * chain. The fixer reads the handoff payload, calls spawn_coding_cli, then
 * routes to the verifier only when the real receipt says "built"; the verifier
 * reads the store, re-checks the candidate SHA and diff scope, and records its receipt.
 */
function createChainResponder(): ScriptedResponder {
  let fixerTurns = 0;
  let verifierTurns = 0;
  return (request) => {
    const agentId = request.agent.id;
    if (agentId === "triager") {
      return {
        content: "",
        toolCalls: [
          {
            id: "call-triage",
            name: "omega_handoff",
            arguments: {
              agent: "fixer",
              reason: "delegate safe fix",
              payload: triagePayload(),
            },
          },
        ],
      };
    }
    if (agentId === "fixer") {
      fixerTurns++;
      const payload = extractHandoffPayload(request);
      if (fixerTurns === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "call-build",
              name: "spawn_coding_cli",
              arguments: {
                cycleId: payload.cycleId,
                task: payload.task,
                baseSha: payload.baseSha,
              },
            },
          ],
        };
      }
      const receiptText = toolMessages(request).map(messageText).join("\n");
      if (!receiptText.includes('"status":"built"')) {
        return {
          content: JSON.stringify({
            action: "monitor",
            risk: "safe",
            task: String(payload.task),
            reason: "build receipt was not built; not routing onward",
          }),
        };
      }
      return {
        content: "",
        toolCalls: [
          {
            id: "call-handoff-verifier",
            name: "omega_handoff",
            arguments: {
              agent: "verifier",
              reason: "candidate built",
              payload: {
                schemaVersion: HANDOFF_SCHEMA_VERSION,
                cycleId: payload.cycleId,
                branch: `night/${payload.cycleId}`,
                baseSha: payload.baseSha,
                candidateSha: extractCandidateFromToolMessages(request),
              },
            },
          },
        ],
      };
    }
    if (agentId === "verifier") {
      verifierTurns++;
      const payload = extractHandoffPayload(request) as {
        cycleId: string;
        branch: string;
        baseSha: string;
        candidateSha: string;
      };
      if (verifierTurns === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "call-read-store",
              name: "read_handoff_store",
              arguments: { cycleId: payload.cycleId },
            },
            {
              id: "call-check-sha",
              name: "check_candidate_sha",
              arguments: {
                cycleId: payload.cycleId,
                baseSha: payload.baseSha,
                candidateSha: payload.candidateSha,
              },
            },
            {
              id: "call-check-diff-scope",
              name: "check_diff_scope",
              arguments: {
                baseSha: payload.baseSha,
                candidateSha: payload.candidateSha,
              },
            },
          ],
        };
      }
      if (verifierTurns === 2) {
        const diffScopeDetail = extractDiffScopeDetail(request);
        return {
          content: "",
          toolCalls: [
            {
              id: "call-record-receipt",
              name: "record_verifier_receipt",
              arguments: {
                cycleId: payload.cycleId,
                branch: payload.branch,
                baseSha: payload.baseSha,
                candidateSha: payload.candidateSha,
                status: "approved",
                checks: [
                  { name: "work-order-consistency", status: "passed" },
                  { name: "build-receipt-honesty", status: "passed" },
                  { name: "candidate-sha-ancestry", status: "passed" },
                  { name: "diff-scope", status: "passed", detail: diffScopeDetail },
                ],
                reason: "cross-record consistency verified",
              },
            },
          ],
        };
      }
      return {
        content: JSON.stringify({
          schemaVersion: HANDOFF_SCHEMA_VERSION,
          cycleId: payload.cycleId,
          candidateSha: payload.candidateSha,
          status: "approved",
          reason: "cross-record consistency verified",
        }),
      };
    }
    return { content: "unscripted agent" };
  };
}

function withTempWorktreeRoot(run: (worktreeRoot: string) => Promise<void>): Promise<void> {
  const worktreeRoot = mkdtempSync(join(tmpdir(), "nightcrew-chain-test-"));
  return run(worktreeRoot).finally(() => {
    rmSync(worktreeRoot, { recursive: true, force: true });
  });
}

test("chain e2e: triager -> fixer -> verifier with fake spawn, real receipts, and immutable store", async () => {
  await withTempWorktreeRoot(async (worktreeRoot) => {
    const store = createInMemoryHandoffStore();
    const { spawn, calls } = fakeChainSpawn();
    const provider = new ScriptedModelProvider("scripted", createChainResponder());
    const { omega } = createNightCrewOmega({
      modelId: "scripted",
      repoRoot: "/repo",
      store,
      provider,
      spawnImpl: spawn,
      cliCommand: "fake-cli",
      cliArgs: ["--cd", "{{worktreeDir}}", "--prompt", "{{task}}"],
      worktreeRoot,
    });

    const approvals: Array<{ from: string; to: string }> = [];
    const result = await omega.run("triager", "night digest", {
      maxHandoffs: 2,
      approveHandoff: async (request) => {
        approvals.push({ from: request.fromAgentId, to: request.toAgentId });
        if (request.fromAgentId === "triager" && request.toAgentId === "fixer") {
          const validation = validateTriageToFixerPayload(request.payload);
          if (!validation.ok) {
            return {
              approved: false,
              reason: `payload failed contract validation: ${validation.errors.join("; ")}`,
              reviewerId: "test-loop",
            };
          }
          store.putWorkOrder({
            schemaVersion: HANDOFF_SCHEMA_VERSION,
            cycleId: validation.value.cycleId,
            task: validation.value.task,
            reason: validation.value.reason ?? "delegated by triager",
            baseSha: validation.value.baseSha,
            issuedAt: new Date().toISOString(),
          });
          return { approved: true, reviewerId: "test-loop" };
        }
        if (request.fromAgentId === "fixer" && request.toAgentId === "verifier") {
          const validation = validateFixerToVerifierPayload(request.payload);
          if (!validation.ok) {
            return {
              approved: false,
              reason: `payload failed contract validation: ${validation.errors.join("; ")}`,
              reviewerId: "test-loop",
            };
          }
          return { approved: true, reviewerId: "test-loop" };
        }
        return { approved: false, reason: "unknown route", reviewerId: "test-loop" };
      },
    });

    assert.equal(result.agentId, "verifier");
    assert.deepEqual(approvals, [
      { from: "triager", to: "fixer" },
      { from: "fixer", to: "verifier" },
    ]);
    assert.equal(result.content.includes('"status":"approved"'), true, result.content);

    const workOrder = store.getWorkOrder(SMOKE_CYCLE_ID);
    assert.ok(workOrder, "approveHandoff should have written the work order");
    assert.equal(workOrder.task, triagePayload().task);
    assert.equal(workOrder.baseSha, SMOKE_BASE_SHA);

    const buildReceipt = store.getBuildReceipt(SMOKE_CYCLE_ID);
    assert.ok(buildReceipt, "fixer build tool must record a receipt");
    assert.equal(buildReceipt.status, "built");
    assert.equal(buildReceipt.candidateSha, SMOKE_CANDIDATE_SHA);
    assert.equal(buildReceipt.commitsVsMain, 1);
    assert.equal(buildReceipt.cliExit, 0);
    assert.equal(buildReceipt.branch, `night/${SMOKE_CYCLE_ID}`);

    const verifierReceipt = store.getVerifierReceipt(SMOKE_CYCLE_ID);
    assert.ok(verifierReceipt, "verifier must record its receipt");
    assert.equal(verifierReceipt.status, "approved");
    assert.equal(verifierReceipt.candidateSha, SMOKE_CANDIDATE_SHA);
    assert.equal(verifierReceipt.baseSha, SMOKE_BASE_SHA);
    assert.equal(verifierReceipt.checks.length, 4);
    const scopeCheck = verifierReceipt.checks.find((check) => check.name === "diff-scope");
    assert.ok(scopeCheck, "verifier must record a diff-scope check");
    assert.equal(scopeCheck.status, "passed");
    assert.equal(
      scopeCheck.detail,
      "2 files changed, +5/-3: crew/agents.ts, crew/verifier-tools.ts",
    );
    assert.equal(verifierReceipt.reason, "cross-record consistency verified");

    const verifierRequest = provider.requests.find((request) => request.agent.id === "verifier");
    assert.ok(verifierRequest, "verifier must run");
    const verifierToolNames = verifierRequest.tools.map((tool) => tool.name);
    assert.ok(verifierToolNames.includes("read_handoff_store"));
    assert.ok(verifierToolNames.includes("check_candidate_sha"));
    assert.ok(verifierToolNames.includes("check_diff_scope"));
    assert.ok(verifierToolNames.includes("record_verifier_receipt"));

    const fakeCliCall = calls.find((call) => call.command === "fake-cli");
    assert.ok(fakeCliCall, "fixer must spawn the coding CLI");
    assert.ok(fakeCliCall.args.join(" ").includes(triagePayload().task));
    assert.ok(
      calls.some(
        (call) =>
          call.command === "npm" &&
          call.args[0] === "test" &&
          call.options.cwd === buildReceipt.worktreeDir,
      ),
      "fixer must verify with npm test inside the worktree",
    );
    const gitSubcommands = calls
      .filter((call) => call.command === "git")
      .map((call) => call.args.slice(0, 2).join(" "));
    assert.ok(gitSubcommands.some((sub) => sub.startsWith("worktree add")));
    assert.ok(gitSubcommands.some((sub) => sub === "rev-parse --verify"));
    assert.ok(gitSubcommands.some((sub) => sub === "cat-file -t"));
    assert.ok(gitSubcommands.some((sub) => sub === "merge-base --is-ancestor"));
    assert.ok(gitSubcommands.some((sub) => sub === "diff --shortstat"));
    assert.ok(gitSubcommands.some((sub) => sub === "diff --name-only"));
    const expectedRange = `${SMOKE_BASE_SHA}...${SMOKE_CANDIDATE_SHA}`;
    for (const optionName of ["--shortstat", "--name-only"]) {
      assert.ok(
        calls.some(
          (call) =>
            call.command === "git" &&
            call.args[0] === "diff" &&
            call.args[1] === optionName &&
            call.args[2] === expectedRange,
        ),
        `verifier must run git diff ${optionName} over ${expectedRange}`,
      );
    }

    assert.throws(
      () =>
        store.putVerifierReceipt({
          ...verifierReceipt,
          status: "rejected",
          reason: "attempted rewrite",
        }),
      /immutable: a verifier receipt has already been stored/,
    );
    assert.throws(
      () => store.putBuildReceipt({ ...buildReceipt, status: "no-commits", candidateSha: null, commitsVsMain: 0 }),
      /immutable: a verifier receipt has already been stored/,
    );
    assert.equal(store.getVerifierReceipt(SMOKE_CYCLE_ID)?.status, "approved");
  });
});

test("chain gating: malformed triager payload is rejected before transfer and never reaches approveHandoff", async () => {
  await withTempWorktreeRoot(async (worktreeRoot) => {
    const store = createInMemoryHandoffStore();
    const { spawn } = fakeChainSpawn();
    let triagerTurns = 0;
    const malformedProvider = new ScriptedModelProvider("scripted", (request) => {
      assert.equal(request.agent.id, "triager");
      triagerTurns++;
      if (triagerTurns === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "call-triage-malformed",
              name: "omega_handoff",
              arguments: {
                agent: "fixer",
                reason: "delegate with malformed payload",
                payload: { ...triagePayload(), cycleId: "not-a-cycle" },
              },
            },
          ],
        };
      }
      return {
        content: JSON.stringify({
          action: "idle",
          risk: "safe",
          task: "none",
          reason: "payload rejected by schema validation",
        }),
      };
    });
    const { omega } = createNightCrewOmega({
      modelId: "scripted",
      repoRoot: "/repo",
      store,
      provider: malformedProvider,
      spawnImpl: spawn,
      cliCommand: "fake-cli",
      cliArgs: ["--cd", "{{worktreeDir}}", "--prompt", "{{task}}"],
      worktreeRoot,
    });

    let approvalCalls = 0;
    const result = await omega.run("triager", "night digest", {
      maxHandoffs: 2,
      approveHandoff: async () => {
        approvalCalls++;
        return { approved: true, reviewerId: "test-loop" };
      },
    });

    assert.equal(approvalCalls, 0, "malformed payload must never reach approveHandoff");
    assert.equal(result.agentId, "triager");
    assert.equal(result.handoff, undefined);
    assert.equal(result.metadata?.handoffBlocked, undefined);
    assert.equal(
      malformedProvider.requests.some((request) => request.agent.id !== "triager"),
      false,
      "no downstream agent may run for a malformed payload",
    );
    assert.equal(triagerTurns, 2, "triager retries once after the tool error");
    const secondRequest = malformedProvider.requests[1];
    const toolText = toolMessages(secondRequest).map(messageText).join("\n");
    assert.ok(
      toolText.includes("Handoff payload failed route inputSchema validation"),
      `expected schema validation tool error, got: ${toolText}`,
    );
    assert.equal(store.snapshot().cycles.length, 0);
  });
});

test("chain gating: approval refusal blocks the handoff and preserves the source output", async () => {
  await withTempWorktreeRoot(async (worktreeRoot) => {
    const store = createInMemoryHandoffStore();
    const { spawn } = fakeChainSpawn();
    const provider = new ScriptedModelProvider("scripted", createChainResponder());
    const { omega } = createNightCrewOmega({
      modelId: "scripted",
      repoRoot: "/repo",
      store,
      provider,
      spawnImpl: spawn,
      cliCommand: "fake-cli",
      cliArgs: ["--cd", "{{worktreeDir}}", "--prompt", "{{task}}"],
      worktreeRoot,
    });

    const approvals: string[] = [];
    const result = await omega.run("triager", "night digest", {
      maxHandoffs: 2,
      approveHandoff: async (request) => {
        approvals.push(`${request.fromAgentId}->${request.toAgentId}`);
        return { approved: false, reason: "denied by test loop", reviewerId: "test-loop" };
      },
    });

    assert.deepEqual(approvals, ["triager->fixer"]);
    assert.equal(result.agentId, "triager");
    const blocked = result.metadata?.handoffBlocked as
      | { reason?: string; reviewerId?: string }
      | undefined;
    assert.ok(blocked, "refused handoff must surface handoffBlocked");
    assert.equal(blocked.reason, "denied by test loop");
    assert.equal(blocked.reviewerId, "test-loop");
    assert.equal(
      provider.requests.some((request) => request.agent.id === "fixer"),
      false,
      "fixer must not run when approval is refused",
    );
    assert.equal(store.getBuildReceipt(SMOKE_CYCLE_ID), undefined);
    assert.equal(store.getVerifierReceipt(SMOKE_CYCLE_ID), undefined);
  });
});

test("chain gating: missing approveHandoff defers the gated route without routing", async () => {
  await withTempWorktreeRoot(async (worktreeRoot) => {
    const store = createInMemoryHandoffStore();
    const { spawn } = fakeChainSpawn();
    const provider = new ScriptedModelProvider("scripted", createChainResponder());
    const { omega } = createNightCrewOmega({
      modelId: "scripted",
      repoRoot: "/repo",
      store,
      provider,
      spawnImpl: spawn,
      cliCommand: "fake-cli",
      cliArgs: ["--cd", "{{worktreeDir}}", "--prompt", "{{task}}"],
      worktreeRoot,
    });

    const result = await omega.run("triager", "night digest", { maxHandoffs: 2 });
    assert.equal(result.agentId, "triager");
    assert.ok(result.metadata?.handoffPending, "no handler on a gated route yields handoffPending");
    assert.equal(
      provider.requests.some((request) => request.agent.id === "fixer"),
      false,
    );
    assert.equal(store.snapshot().cycles.length, 0);
  });
});

test("chain honesty: verification-failed build never reaches the verifier", async () => {
  await withTempWorktreeRoot(async (worktreeRoot) => {
    const store = createInMemoryHandoffStore();
    const { spawn } = fakeChainSpawn({ verifyStatus: 1 });
    const provider = new ScriptedModelProvider("scripted", createChainResponder());
    const { omega } = createNightCrewOmega({
      modelId: "scripted",
      repoRoot: "/repo",
      store,
      provider,
      spawnImpl: spawn,
      cliCommand: "fake-cli",
      cliArgs: ["--cd", "{{worktreeDir}}", "--prompt", "{{task}}"],
      worktreeRoot,
    });

    const approvals: string[] = [];
    const result = await omega.run("triager", "night digest", {
      maxHandoffs: 2,
      approveHandoff: async (request) => {
        approvals.push(`${request.fromAgentId}->${request.toAgentId}`);
        if (request.fromAgentId === "triager") {
          const validation = validateTriageToFixerPayload(request.payload);
          if (validation.ok) {
            store.putWorkOrder({
              schemaVersion: HANDOFF_SCHEMA_VERSION,
              cycleId: validation.value.cycleId,
              task: validation.value.task,
              reason: validation.value.reason ?? "delegated by triager",
              baseSha: validation.value.baseSha,
              issuedAt: new Date().toISOString(),
            });
          }
        }
        return { approved: true, reviewerId: "test-loop" };
      },
    });

    assert.deepEqual(approvals, ["triager->fixer"]);
    assert.equal(result.agentId, "fixer");
    const buildReceipt = store.getBuildReceipt(SMOKE_CYCLE_ID);
    assert.ok(buildReceipt);
    assert.equal(buildReceipt.status, "verification-failed");
    assert.equal(buildReceipt.candidateSha, SMOKE_CANDIDATE_SHA);
    assert.equal(store.getVerifierReceipt(SMOKE_CYCLE_ID), undefined);
    assert.equal(
      provider.requests.some((request) => request.agent.id === "verifier"),
      false,
    );
  });
});
