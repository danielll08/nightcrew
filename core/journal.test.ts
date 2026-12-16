import { test } from "node:test";
import assert from "node:assert/strict";
import { Journal } from "./journal.ts";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("journal writes entries", () => {
  const dir = tmpdir();
  const journal = new Journal(dir);
  const logPath = (journal as any).logPath;
  journal.write("step", "hello");
  const log = readFileSync(logPath, "utf8");
  assert.match(log, /\[[0-9-T:Z.]+\] \[STEP\] hello/);
  unlinkSync(logPath);
});
