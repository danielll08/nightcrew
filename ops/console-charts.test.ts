import { strictEqual, ok } from "node:assert";
import { describe, it } from "node:test";
import { svgBurndown, svgOutcomeBars, svgTickTimeline } from "./console-charts.ts";
import type { NightAggregate } from "./ledger-activity.ts";

describe("svgBurndown", () => {
  const series = [
    { at: "2026-12-17T04:00:00Z", count: 22 },
    { at: "2026-12-17T10:00:00Z", count: 20 },
    { at: "2026-12-18T04:00:00Z", count: 18 },
    { at: "2026-12-19T04:00:00Z", count: 16 },
  ];

  it("renders a step path and labels the current value", () => {
    const svg = svgBurndown(series);
    ok(svg.includes("<svg"), "svg element");
    ok(svg.includes("H"), "step horizontal segments");
    ok(svg.includes(">16</text>"), "current value labeled");
    ok(svg.includes("burndown-dot"), "final dot");
  });

  it("a falling series ends lower than it starts", () => {
    const svg = svgBurndown(series);
    // y coordinates grow downward in svg — the last point's cy should be LARGER
    // (lower on screen) than the first point's y in the path start
    const pathStart = svg.match(/M [\d.]+ ([\d.]+)/);
    const dot = svg.match(/cy="([\d.]+)"/);
    ok(pathStart && dot, "both present");
    ok(Number.parseFloat(dot![1]) > Number.parseFloat(pathStart![1]), "descending debt descends visually");
  });

  it("returns empty string for fewer than two points — a gap, not a fake flat line", () => {
    strictEqual(svgBurndown([]), "");
    strictEqual(svgBurndown([{ at: "2026-12-17T04:00:00Z", count: 5 }]), "");
  });
});

describe("svgOutcomeBars", () => {
  const nights: NightAggregate[] = [
    { date: "2026-12-18", cycles: 10, merged: 2, refused: 3, quotaSkipped: 4, cliFailed: 0, delegatedOpen: 0, idle: 1 },
    { date: "2026-12-19", cycles: 20, merged: 5, refused: 2, quotaSkipped: 8, cliFailed: 1, delegatedOpen: 0, idle: 4 },
  ];

  it("renders one row per night with honest segment classes", () => {
    const svg = svgOutcomeBars(nights);
    strictEqual((svg.match(/ob-merged/g) || []).length, 2);
    strictEqual((svg.match(/ob-quota/g) || []).length, 2);
    ok(svg.includes("12-18") && svg.includes("12-19"), "night labels");
  });

  it("scales segments proportionally to the largest night", () => {
    const svg = svgOutcomeBars(nights);
    // the first merged segment (2 of max 20 cycles) should be half the width of the
    // second night's merged segment at the same scale — widths appear as rect width attrs
    const widths = [...svg.matchAll(/width="([\d.]+)" height="15" rx="2.5" class="ob-merged"/g)].map((m) => Number.parseFloat(m[1]));
    strictEqual(widths.length, 2);
    ok(Math.abs(widths[1] / widths[0] - 5 / 2) < 0.01, `proportional (got ${widths[0]}, ${widths[1]})`);
  });

  it("omits zero-value segments rather than drawing invisible noise", () => {
    const svg = svgOutcomeBars(nights);
    // cliFailed is 0 in night one and 1 in night two — exactly one ob-failed rect
    strictEqual((svg.match(/ob-failed/g) || []).length, 1);
  });

  it("empty input yields empty string", () => {
    strictEqual(svgOutcomeBars([]), "");
  });
});

describe("svgTickTimeline", () => {
  const entries = [
    { cycleId: "cyc-20261219-230", at: "2026-12-19T12:00:00Z", outcome: "merged" },
    { cycleId: "cyc-20261219-231", at: "2026-12-19T13:00:00Z", outcome: "refused" },
    { cycleId: "cyc-20261219-232", at: "2026-12-19T14:00:00Z", outcome: "quota-skipped" },
  ] as never;

  it("one tick per cycle, merges taller than the rest", () => {
    const svg = svgTickTimeline(entries);
    strictEqual((svg.match(/tt-merged/g) || []).length, 1);
    strictEqual((svg.match(/tt-refused/g) || []).length, 1);
    strictEqual((svg.match(/tt-quota-skipped/g) || []).length, 1);
    ok(svg.includes('stroke-width="2.8"'), "merge tick emphasized");
  });

  it("carries cycle identity in the tick title for hover truth", () => {
    const svg = svgTickTimeline(entries);
    ok(svg.includes("cyc-20261219-230 — merged"), "title present");
  });

  it("empty input yields empty string", () => {
    strictEqual(svgTickTimeline([]), "");
  });
});
