import { match, doesNotMatch, strictEqual } from "node:assert";
import { describe, it } from "node:test";
import type { CycleEntry, NightAggregation } from "./ledger-activity.ts";
import { renderStatsSection } from "./console-stats.ts";

const emptyLedger: NightAggregation = {
  nights: [],
  totals: { cycles: 0, merged: 0, refused: 0, nights: 0 },
  openIssuesSeries: [],
};
const generatedAt = new Date("2026-12-20T07:00:00Z");

describe("renderStatsSection", () => {
  it("explains when ledger totals, the morning report, and activity become available", () => {
    const html = renderStatsSection(emptyLedger, [], null, [], generatedAt);
    match(html, /No nights on ledger yet.*<code>runs\/<\/code>/);
    match(html, /no morning report yet.*<code>npm run night<\/code>/);
    match(html, /No cycles recorded yet.*cycle’s outcome and the task/);
    doesNotMatch(html, /class="figures"|class="act-list"/);
  });

  it("groups the metric labels, ledger totals, and latest-night deltas", () => {
    const night = {
      date: "2026-12-18",
      cycles: 10, merged: 3, refused: 2,
      quotaSkipped: 0, cliFailed: 0, delegatedOpen: 0, idle: 5,
    };
    const aggregation: NightAggregation = {
      nights: [night, { ...night, date: "2026-12-19", cycles: 14, refused: 0, idle: 11 }],
      totals: { cycles: 24, merged: 6, refused: 2, nights: 2 },
      openIssuesSeries: [],
    };

    const html = renderStatsSection(aggregation, [], null, [], generatedAt);
    match(html, /<dl class="figures">/);
    match(html, /<dt>Cycles run<\/dt><dd><b>24<\/b><span class="delta flat">\+4 vs last night<\/span><\/dd>/);
    match(html, /<dt>Merges recorded<\/dt><dd><b>6<\/b><span class="delta flat">±0 vs last night<\/span><\/dd>/);
    match(html, /<dt>Guard refusals<\/dt><dd><b>2<\/b><span class="delta flat">−2 vs last night<\/span><\/dd>/);
  });

  it("renders narrative paragraphs and pairs each digest label with its value", () => {
    const digest = {
      date: "2026-12-19",
      path: "runs/morning-report-2026-12-19.md",
      elapsedHours: "8",
      cycles: "12",
      happened: "The crew **landed** a fix.\n\nNow watch `main`.",
      needsAttention: [],
      stats: [["Cycles", "12"], ["Coverage", ""]] as Array<[string, string]>,
    };
    const html = renderStatsSection(emptyLedger, [], digest, [], generatedAt);
    match(html, /<p>The crew <strong>landed<\/strong> a fix\.<\/p><p>Now watch <code>main<\/code>\.<\/p>/);
    match(html, /<dl class="digest-stats"><div class="spill"><dt>Cycles<\/dt><dd>12<\/dd>/);
    match(html, /<dt>Coverage<\/dt><dd class="stats-unreported">Not reported<\/dd>/);
    match(renderStatsSection(emptyLedger, [], { ...digest, happened: "" }, [], generatedAt), /no overnight narrative/);
  });

  it("reports the activity group limit and retains the full escaped task", () => {
    const task = 'check "quoted" <entries> ' + "then inspect the ledger ".repeat(5);
    const activity: CycleEntry[] = Array.from({ length: 17 }, (_, index) => ({
      cycleId: `cyc-20261220-${String(28 - index).padStart(3, "0")}`,
      at: "2026-12-20T06:43:00Z",
      outcome: "idle-or-wait",
      triageTask: index < 2 ? task : `Review ${index}`,
    }));
    const html = renderStatsSection(emptyLedger, [], null, activity, generatedAt);
    strictEqual((html.match(/<li class="act-row">/g) || []).length, 15);
    match(html, /Showing 15 of 16 groups/);
    match(html, /<time class="act-when" datetime="2026-12-20T06:43:00Z"/);
    match(html, /#027–#028 <span class="act-count" aria-label="2 cycles">×2/);
    match(html, /title="check &quot;quoted&quot; &lt;entries&gt; (then inspect the ledger ){5}"/);
  });
});
