import { strict as assert } from "node:assert";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { HANDOFF_SCHEMA_VERSION } from "./handoff-contract.ts";

export const SMOKE_CYCLE_ID = "cyc-20251220-001";
export const SMOKE_BASE_SHA = "a".repeat(40);
export const SMOKE_CANDIDATE_SHA = "b".repeat(40);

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

export function toolMessages(request: ModelRequest) {
  return request.messages.filter((message) => message.role === "tool");
}

export function triagePayload() {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: SMOKE_CYCLE_ID,
    task: "Fix typescript:S100 in crew/example.ts:12",
    baseSha: SMOKE_BASE_SHA,
    reason: "Safe mechanical fix.",
  };
}

export function fixerToVerifierPayload(candidateSha = SMOKE_CANDIDATE_SHA) {
  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    cycleId: SMOKE_CYCLE_ID,
    branch: `night/${SMOKE_CYCLE_ID}`,
    baseSha: SMOKE_BASE_SHA,
    candidateSha,
  };
}

/** Scripted chain: triager hands to fixer, fixer hands to verifier, verifier answers. */
export function createHandoffChainResponder(): ScriptedResponder {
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
      const payload = extractHandoffPayload(request) as {
        cycleId: string;
        baseSha: string;
      };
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
                candidateSha: SMOKE_CANDIDATE_SHA,
              },
            },
          },
        ],
      };
    }
    return {
      content: JSON.stringify({
        schemaVersion: HANDOFF_SCHEMA_VERSION,
        cycleId: SMOKE_CYCLE_ID,
        candidateSha: SMOKE_CANDIDATE_SHA,
        status: "approved",
        reason: "scripted verifier approval",
      }),
    };
  };
}
