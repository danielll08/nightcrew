import { test } from "node:test";
import assert from "node:assert";
import { computeShiftStats, generateMorningReport } from "./morning-report.ts";
import { readFileSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("computeShiftStats parses sample shift fixture correctly", () => {
  const stats = computeShiftStats("ops/fixtures/sample-shift.md", "runs/supervisor-night-1.md", "2026-12-16");
  assert.equal(stats.cycleCount, 4);
  assert.equal(stats.errorCount, 2); // cycle 007 (unparseable) and cycle 011 (delegation failed)
  assert.equal(stats.delegationAttempts, 1);
  assert.equal(stats.restartEvents >= 1, true);
});

test("computeShiftStats resets stale sonar issues correctly", () => {
  const stats = computeShiftStats("ops/fixtures/stale-issues-shift.md", "runs/supervisor-night-1.md", "2026-12-17");
  assert.equal(stats.cycleCount, 2);
  assert.equal(stats.sonarOpenIssuesCount, 0);
  assert.equal(stats.sonarOpenIssuesTop.length, 0);
});

test("generateMorningReport fallback path with echo/error generates honest report", async () => {
  const tmpRunDir = join(tmpdir(), `morning-test-runs-${Date.now()}`);
  const tmpStateDir = join(tmpdir(), `morning-test-state-${Date.now()}`);
  mkdirSync(tmpRunDir, { recursive: true });
  mkdirSync(tmpStateDir, { recursive: true });

  process.env.NIGHT_RUNS_DIR = tmpRunDir;
  process.env.NIGHT_STATE_DIR = tmpStateDir;
  process.env.NIGHT_MODEL = "echo";
  process.env.FORCE_REPORTER_ERROR = "true";
  
  const reportPath = await generateMorningReport("2026-12-16");
  assert.equal(existsSync(reportPath), true);
  const content = readFileSync(reportPath, "utf-8");
  assert.match(content, /this report was composed without model assistance because/);
  assert.match(content, /## what happened overnight — the narrative/);
  assert.match(content, /## crashes and recoveries — honest count \+ what the log shows/);
  assert.match(content, /## delegations — attempts, outcomes, branches/);
  assert.match(content, /## what did NOT work — mandatory section, honest failures\/degradations/);
  assert.match(content, /## needs your attention — actionable triage & quality gate status/);
  assert.match(content, /## stats appendix — the raw numbers/);
  
  delete process.env.FORCE_REPORTER_ERROR;
  delete process.env.NIGHT_MODEL;
  delete process.env.NIGHT_RUNS_DIR;
  delete process.env.NIGHT_STATE_DIR;
  rmSync(tmpRunDir, { recursive: true, force: true });
  rmSync(tmpStateDir, { recursive: true, force: true });
});
