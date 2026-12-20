import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createTeam, runCrewOnce } from "../crew/team.ts";

test("crew assembly: createTeam constructs without throwing", () => {
  const omega = createTeam();
  assert.ok(omega, "Team should be created");
});

test("echo plumbing: runCrewOnce returns result with Echo:", async () => {
  const result = await runCrewOnce("hello");
  assert.ok(result.content.includes("Echo:"), `Content should contain "Echo:", got: ${result.content}`);
});
