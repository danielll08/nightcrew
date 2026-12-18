import { strictEqual, ok } from "node:assert";
import { describe, it } from "node:test";
import { summarizeLcov, isFresh, FRESHNESS_WINDOW_MS } from "./coverage-refresh.ts";

describe("coverage-refresh", () => {
  it("sums LF/LH line counts into a coverage percentage", () => {
    const lcov = "TN:\nSF:ops/night-loop.ts\nLF:10\nLH:8\nend_of_record\nSF:crew/sonar.ts\nLF:5\nLH:5\nend_of_record\n";
    const summary = summarizeLcov(lcov);
    strictEqual(summary.linesFound, 15);
    strictEqual(summary.linesHit, 13);
    strictEqual(summary.pct, 87);
  });

  it("treats a report without line counts as zero coverage", () => {
    const summary = summarizeLcov("TN:\n");
    strictEqual(summary.linesFound, 0);
    strictEqual(summary.pct, 0);
  });

  it("reports freshness within the scan's two-hour window", () => {
    const now = Date.now();
    ok(isFresh(now - 60 * 1000, now));
    ok(!isFresh(now - 3 * 60 * 60 * 1000, now));
    ok(!isFresh(now - FRESHNESS_WINDOW_MS, now));
  });
});
