import { test } from "node:test";
import { strict as assert } from "node:assert";
import { safeSpawnSync } from "./spawn-helper.ts";

test("safeSpawnSync executes echo command and returns output", () => {
  const res = safeSpawnSync("node", ["-v"], { encoding: "utf-8" });
  assert.equal(res.status, 0);
  assert.ok(res.stdout.startsWith("v"), `Should start with v, got ${res.stdout}`);
});
