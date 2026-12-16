import { test } from "node:test";
import assert from "node:assert";
import { computeShiftStats, generateMorningReport } from "./morning-report.ts";
import { readFileSync, rmSync, existsSync } from "node:fs";

test("computeShiftStats parses sample shift fixture correctly", () => {
  const stats = computeShiftStats("ops/fixtures/sample-shift.md", "runs/supervisor-night-1.md", "2026-12-16");
  assert.equal(stats.cycleCount, 4);
  assert.equal(stats.errorCount, 2); // cycle 007 (unparseable) and cycle 011 (delegation failed)
  assert.equal(stats.delegationAttempts, 1);
  assert.equal(stats.restartEvents >= 1, true);
});

test("generateMorningReport fallback path with echo/error generates honest report", async () => {
  process.env.NIGHT_MODEL = "echo";
  process.env.FORCE_REPORTER_ERROR = "true";
  const reportPath = await generateMorningReport("2026-12-16");
  assert.equal(existsSync(reportPath), true);
  const content = readFileSync(reportPath, "utf-8");
  assert.match(content, /this report was composed without model assistance because/);
  assert.match(content, /## what happened overnight/);
  assert.match(content, /## crashes and recoveries/);
  assert.match(content, /## delegations/);
  assert.match(content, /## what did NOT work/);
  assert.match(content, /## stats appendix/);
  delete process.env.FORCE_REPORTER_ERROR;
});
