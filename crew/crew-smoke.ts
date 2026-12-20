import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createInMemoryHandoffStore } from "./handoff-contract.ts";
import { createNightCrewOmega } from "./night-crew.ts";
import {
  createHandoffChainResponder,
  ScriptedModelProvider,
  SMOKE_CYCLE_ID,
} from "./crew-test-helpers.ts";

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
  const advertised = JSON.stringify(triagerRequest.tools);
  assert.ok(
    advertised.includes("\\\"cycleId\\\""),
    "handoff tool description must advertise the triage payload schema",
  );
  assert.ok(
    advertised.includes("\\\"schemaVersion\\\""),
    "handoff tool description must advertise schemaVersion",
  );
  assert.equal(
    advertised.includes(SMOKE_CYCLE_ID),
    false,
    "schema advertisements must not leak concrete payload values",
  );
});
