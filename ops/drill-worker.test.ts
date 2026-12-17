import { test } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { performDrill } from "./drill-worker.ts";

test("drill-worker completes the workflow", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    await performDrill(dir);
    assert.ok(existsSync(join(dir, "drill-state.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
