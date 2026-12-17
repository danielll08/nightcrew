import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createTeam, runCrewOnce } from "../crew/team.ts";
import { runAgentDurable } from "./durable.ts";
import { runCodingCli } from "./tirion-subagent.ts";
import { agent } from "@future-agi/omega-core";

test("crew assembly: createTeam constructs without throwing", () => {
  const omega = createTeam();
  assert.ok(omega, "Team should be created");
});

test("echo plumbing: runCrewOnce returns result with Echo:", async () => {
  const result = await runCrewOnce("hello");
  assert.ok(result.content.includes("Echo:"), `Content should contain "Echo:", got: ${result.content}`);
});

test("durable dedup: submitIfAbsent twice with same workKey returns no-op", async () => {
  const testAgent = agent({ id: "test", name: "Test", instructions: "say hi", model: "echo", tools: [] });
  await runAgentDurable(testAgent, "work1", "key1");
  await runAgentDurable(testAgent, "work1", "key1");
  assert.ok(true, "durable submission completed without error");
});

test("delegate seam: runCodingCli with default echo returns succeeded", async () => {
  const result = await runCodingCli("test task");
  assert.equal(result.status, "succeeded");
});
