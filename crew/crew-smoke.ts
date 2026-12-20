import { test } from "node:test";
import { strict as assert } from "node:assert";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { createInMemoryHandoffStore, HANDOFF_SCHEMA_VERSION } from "./handoff-contract.ts";
import { createNightCrewOmega } from "./night-crew.ts";

const CYCLE_ID = "cyc-20251220-001";
const BASE_SHA = "a".repeat(40);
const CANDIDATE_SHA = "b".repeat(40);

export type ScriptedResponder = (request: ModelRequest) => ModelResponse | Promise<ModelResponse>;

/** Deterministic provider double: records every request and answers via `responder`. */
export class ScriptedModelProvider implements ModelProvider {
  readonly id: string;
  readonly supports = ["text"] as const;
  readonly billing = "free" as const;
  readonly requests: ModelRequest[] = [];
  private readonly responder: ScriptedResponder;

  constructor(id: string, responder: ScriptedResponder) {
    this.id = id;
    this.responder = responder;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    return this.responder(request);
  }
}

export function messageText(message: { content: unknown }): string {
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
      .join("");
  }
  return "";
}

/** Parses the `Handoff payload: <JSON>` block out of the last user message of a hop. */
export function extractHandoffPayload(request: ModelRequest): Record<string, unknown> {
  const userMessages = request.messages.filter((message) => message.role === "user");
  const last = userMessages[userMessages.length - 1];
  const text = last ? messageText(last) : "";
  const marker = "Handoff payload:";
  const index = text.lastIndexOf(marker);
  assert.ok(index >= 0, `no handoff payload found in hop input: ${text}`);
  const jsonText = text.slice(index + marker.length).trim();
  return JSON.parse(jsonText) as Record<string, unknown>;
}

export function triagePayload() {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    task: "Fix typescript:S100 in crew/example.ts:12",
    baseSha: BASE_SHA,
    reason: "Safe mechanical fix.",
  };
}

export function fixerToVerifierPayload() {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: CYCLE_ID,
    branch: `night/${CYCLE_ID}`,
    baseSha: BASE_SHA,
    candidateSha: CANDIDATE_SHA,
  };
}

/** Scripted chain: triager hands to fixer, fixer hands to verifier, verifier answers. */
export function createHandoffChainResponder(options: {
  fixerBuildResult?: Record<string, unknown>;
} = {}): ScriptedResponder {
  return (request) => {
    const agentId = request.agent.id;
    if (agentId === "triager") {
      return {
        content: "",
        toolCalls: [
          {
            id: "call-triager-handoff",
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
      const hasToolResult = request.messages.some((message) => message.role === "tool");
      const payload = extractHandoffPayload(request) as {
        cycleId: string;
        task: string;
        baseSha: string;
      };
      if (!hasToolResult && options.fixerBuildResult !== undefined) {
        return {
          content: "",
          toolCalls: [
            {
              id: "call-fixer-build",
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
      return {
        content: "",
        toolCalls: [
          {
            id: "call-fixer-handoff",
            name: "omega_handoff",
            arguments: {
              agent: "verifier",
              reason: "candidate built",
              payload: {
                schemaVersion: HANDOFF_SCHEMA_VERSION,
                cycleId: payload.cycleId,
                branch: `night/${payload.cycleId}`,
                baseSha: payload.baseSha,
                candidateSha: CANDIDATE_SHA,
              },
            },
          },
        ],
      };
    }
    return {
      content: JSON.stringify({
        schemaVersion: HANDOFF_SCHEMA_VERSION,
        cycleId: CYCLE_ID,
        candidateSha: CANDIDATE_SHA,
        status: "approved",
        reason: "scripted verifier approval",
      }),
    };
  };
}

export function toolNamesFor(request: ModelRequest): string[] {
  return request.tools.map((tool) => tool.name);
}

test("night crew echo smoke: chain assembles and runs a plain echo round-trip", async () => {
  const store = createInMemoryHandoffStore();
  const { omega, store: exposed } = createNightCrewOmega({
    modelId: "echo",
    repoRoot: process.cwd(),
    store,
  });
  assert.equal(exposed, store);
  const result = await omega.run("triager", "hello", { maxHandoffs: 0 });
  assert.ok(result.content.includes("Echo:"), `expected echo reply, got: ${result.content}`);
});

test("night crew policy smoke: triager is offered omega_handoff with triage payload schema", async () => {
  const approvals: unknown[] = [];
  const provider = new ScriptedModelProvider("scripted", createHandoffChainResponder());
  const store = createInMemoryHandoffStore();
  const { omega } = createNightCrewOmega({
    modelId: "scripted",
    repoRoot: process.cwd(),
    store,
    provider,
  });

  const result = await omega.run("triager", "night digest", {
    maxHandoffs: 2,
    approveHandoff: async (request) => {
      approvals.push(request);
      return { approved: true, reviewerId: "test" };
    },
  });

  assert.equal(result.agentId, "verifier");
  assert.equal(approvals.length, 2, "both handoffs must pass through approveHandoff");
  assert.ok(result.content.includes('"approved"'), `verifier answer: ${result.content}`);

  const triagerRequest = provider.requests.find((request) => request.agent.id === "triager");
  assert.ok(triagerRequest, "triager was invoked");
  const handoffTool = triagerRequest.tools.find((tool) => tool.name === "omega_handoff");
  assert.ok(handoffTool, "omega_handoff tool must be offered to the triager");
  const description = JSON.stringify(handoffTool.inputSchema);
  assert.ok(description.includes('"omega_handoff"') || JSON.stringify(handoffTool).includes("fixer"));
  assert.ok(
    JSON.stringify(triagerRequest.tools).includes("\\\"cycleId\\\""),
    "handoff tool description must advertise the triage payload schema",
  );
  assert.ok(
    JSON.stringify(triagerRequest.tools).includes(`\\\"${CYCLE_ID}\\\"`) === false,
    "schema advertisements must not leak concrete payload values",
  );
});
