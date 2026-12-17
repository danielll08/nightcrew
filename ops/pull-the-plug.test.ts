import { test } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { runDrill } from "./pull-the-plug.ts";

test("pull-the-plug completes the drill successfully", async () => {
  const workerPath = join(process.cwd(), "ops/drill-worker.ts");
  const success = await runDrill(workerPath);
  assert.ok(success);
});
