import { createTeam } from "../crew/team.ts";
import { strict as assert } from "node:assert";

async function smokeTest() {
  console.log("Starting smoke test...");
  const omega = createTeam();
  const result = await omega.run("triager", "Review new PRs", { maxHandoffs: 2 });
  console.log("Run completed:", result);
  assert(result, "Run should return a result");
}

smokeTest().catch(err => {
  console.error(err);
  process.exit(1);
});
