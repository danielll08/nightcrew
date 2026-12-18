import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { safeSpawnSync } from "./spawn-helper.ts";
import { pathToFileURL } from "node:url";

export const COVERAGE_DIR = () => join(process.cwd(), "coverage");
export const LCOV_PATH = () => join(COVERAGE_DIR(), "lcov.info");
export const FRESHNESS_WINDOW_MS = 2 * 60 * 60 * 1000;

// Percent line coverage from an lcov report, using the same LF/LH sums the night-loop scan uses.
export function summarizeLcov(lcov: string): { linesFound: number; linesHit: number; pct: number } {
  const lfs = (lcov.match(/^LF:(\d+)/gm) || []).reduce((acc, m) => acc + Number.parseInt(m.split(":")[1]), 0);
  const lhs = (lcov.match(/^LH:(\d+)/gm) || []).reduce((acc, m) => acc + Number.parseInt(m.split(":")[1]), 0);
  return { linesFound: lfs, linesHit: lhs, pct: lfs > 0 ? Math.round((lhs / lfs) * 100) : 0 };
}

export function isFresh(mtimeMs: number, nowMs: number, windowMs = FRESHNESS_WINDOW_MS): boolean {
  return nowMs - mtimeMs < windowMs;
}

// Regenerate the coverage artifact the night-loop scan and Sonar read, then report its freshness.
export function refreshCoverage(runDir = process.cwd()): string {
  const result = safeSpawnSync("npm", ["run", "test:coverage"], { cwd: runDir, timeout: 600000, encoding: "utf-8" });
  const lcov = LCOV_PATH();
  if (!existsSync(lcov)) {
    throw new Error(`coverage generation produced no lcov report (exit ${result.status})`);
  }
  const summary = summarizeLcov(readFileSync(lcov, "utf-8"));
  const fresh = isFresh(statSync(lcov).mtimeMs, Date.now());
  return `coverage: ${summary.pct}% (${summary.linesHit}/${summary.linesFound} lines, ${fresh ? "fresh" : "stale"})`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(refreshCoverage());
  } catch (e: any) {
    console.error(e.message);
    process.exit(1);
  }
}
