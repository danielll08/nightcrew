import { strictEqual, ok } from "node:assert";
import { describe, it } from "node:test";
import { svgBurndown, svgOutcomeBars, svgTickTimeline } from "./console-charts.ts";
import type { CycleEntry, NightAggregate } from "./ledger-activity.ts";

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

  it("carries an accessible title, text fallback summary and static first paint", () => {
    const svg = svgBurndown(series);
    ok(svg.includes('role="img" aria-label="open issues over time"'));
    ok(svg.includes("<title>open issues over time</title>"));
    ok(svg.includes("<desc>4 measuring scans; open issues moved from 22 on 2026-12-17 to 16 on 2026-12-19.</desc>"));
    ok(!svg.includes("<animate") && !svg.includes("@keyframes"), "no entry animation on first paint");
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

  it("reserves space above the highest gridline for the scope annotation", () => {
    const svg = svgBurndown([
      { at: "2026-12-17T04:00:00Z", count: 1 },
      { at: "2026-12-18T17:03:55.542Z", count: 20 },
      { at: "2026-12-19T04:00:00Z", count: 16 },
    ], 280);
    const note = svg.match(/<text x="([\d.]+)%" y="(\d+)" text-anchor="end"[^>]*>scope widens/);
    const guide = svg.match(/<line x1="([\d.]+)%" y1="(\d+)" x2="[\d.]+%" y2="(\d+)"[^>]+stroke-dasharray/);
    const topGrid = svg.match(/<line x2="100%" y1="(\d+)"[^>]*\/>\s*<text[^>]*>20<\/text>/);
    ok(note && guide && topGrid);
    strictEqual(note[1], guide[1]);
    ok(+note[2] < +guide[2] && +guide[3] < +topGrid[1]);
    ok(svg.includes('vector-effect="non-scaling-stroke"'));
  });

  it("plots equal timestamps without inventing elapsed time or a filled area", () => {
    const svg = svgBurndown([series[0], { ...series[0], count: 19 }]);
    ok(svg.includes('cx="50%"'));
    ok(!svg.includes('fill="url(#bd-fade)"'));
    strictEqual((svg.match(/>12-17<\/text>/g) ?? []).length, 1);
  });

  it("reports other increases without attributing them to the scope change", () => {
    const points = [
      { at: "2026-12-18T17:00:00Z", count: 1 },
      { at: "2026-12-18T18:00:00Z", count: 8 },
    ];
    const svg = svgBurndown(points);
    ok(svg.includes(">+7 issues</text>"));
    ok(!svg.includes("scope widens"));
    strictEqual(svg, svgBurndown(points));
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
    const widths = [...svg.matchAll(/width="([\d.]+)%"[^>]*class="ob-merged"/g)].map((m) => Number.parseFloat(m[1]));
    strictEqual(widths.length, 2);
    ok(Math.abs(widths[1] / widths[0] - 5 / 2) < 0.01, `proportional (got ${widths[0]}, ${widths[1]})`);
  });

  it("shows the shared capacity behind each row, including nights with no cycles", () => {
    const zero = { ...nights[0], cycles: 0, merged: 0, refused: 0, quotaSkipped: 0, idle: 0 };
    const svg = svgOutcomeBars([zero, nights[1]], 280);
    strictEqual((svg.match(/<rect [^>]*width="100%"/g) ?? []).length, 2);
    strictEqual((svg.match(/class="ob-merged"/g) ?? []).length, 1);
    ok(svg.includes('text-anchor="end" xml:space="preserve"'));
    ok(svg.includes(">0m  0r</text>"));
    ok(svg.includes('x="25%"') && svg.includes('width="10%"'));
  });

  it("omits zero-value segments rather than drawing invisible noise", () => {
    const svg = svgOutcomeBars(nights);
    // cliFailed is 0 in night one and 1 in night two — exactly one ob-failed rect
    strictEqual((svg.match(/ob-failed/g) || []).length, 1);
  });

  it("empty input yields empty string", () => {
    strictEqual(svgOutcomeBars([]), "");
  });

  it("publishes an accessible name and per-night text summary", () => {
    const svg = svgOutcomeBars(nights);
    ok(svg.includes('role="img" aria-label="outcomes per night"'));
    ok(svg.includes("<title>outcomes per night</title>"));
    ok(svg.includes("<desc>2026-12-18: 10 cycles, 2 merged, 3 refused, 4 quota-skipped; 2026-12-19: 20 cycles, 5 merged, 2 refused, 8 quota-skipped.</desc>"));
  });
});

describe("svgTickTimeline", () => {
  const entries: CycleEntry[] = [
    { cycleId: "cyc-20261219-230", at: "2026-12-19T12:00:00Z", outcome: "merged" },
    { cycleId: "cyc-20261219-231", at: "2026-12-19T13:00:00Z", outcome: "refused" },
    { cycleId: "cyc-20261219-232", at: "2026-12-19T14:00:00Z", outcome: "quota-skipped" },
  ];

  it("one tick per cycle, merges taller than the rest", () => {
    const svg = svgTickTimeline(entries);
    strictEqual((svg.match(/tt-merged/g) || []).length, 1);
    strictEqual((svg.match(/tt-refused/g) || []).length, 1);
    strictEqual((svg.match(/tt-quota-skipped/g) || []).length, 1);
    const merge = svg.match(/<line x1="0%" y1="(\d+)" x2="0%" y2="(\d+)"[^>]*class="tt-merged"/);
    const refusal = svg.match(/<line x1="50%" y1="(\d+)" x2="50%" y2="(\d+)"[^>]*class="tt-refused"/);
    ok(merge && refusal);
    strictEqual(merge[2], refusal[2]);
    ok(+merge[1] < +refusal[1], "merge rises farther above the common baseline");
    ok(svg.indexOf("tt-merged") > svg.indexOf("tt-refused"));
  });

  it("uses elapsed time for tick placement and UTC axis labels", () => {
    const svg = svgTickTimeline([entries[0], { ...entries[1], at: "2026-12-19T12:15:00Z" }, entries[2]], 280);
    ok(/x1="12.5%"[^>]*class="tt-refused"/.test(svg));
    ok(/x="50%"[^>]*>13:00z<\/text>/.test(svg));
    ok(/x="100%"[^>]*>14:00z<\/text>/.test(svg));
  });

  it("renders one centered mark and one time label for a single cycle", () => {
    const svg = svgTickTimeline([entries[0]]);
    ok(/x1="50%"[^>]*class="tt-merged"/.test(svg));
    strictEqual((svg.match(/<text /g) ?? []).length, 1);
    ok(svg.includes(">12:00z</text>"));
  });

  it("carries cycle identity in the tick title for hover truth", () => {
    const svg = svgTickTimeline(entries);
    ok(svg.includes("cyc-20261219-230 — merged"), "title present");
  });

  it("empty input yields empty string", () => {
    strictEqual(svgTickTimeline([]), "");
  });

  it("publishes an accessible name and cycle-span text summary", () => {
    const svg = svgTickTimeline(entries);
    ok(svg.includes('role="img" aria-label="last shift timeline"'));
    ok(svg.includes("<title>last shift timeline</title>"));
    ok(svg.includes("<desc>3 cycles from 2026-12-19T12:00:00Z to 2026-12-19T14:00:00Z; 1 merged.</desc>"));
  });
});
