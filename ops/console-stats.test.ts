import { match, doesNotMatch, strictEqual, ok } from "node:assert";
import { describe, it } from "node:test";
import type { CycleEntry, NightAggregation } from "./ledger-activity.ts";
import { renderStatsSection } from "./console-stats.ts";
import { renderPage } from "./console-shell.ts";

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
    doesNotMatch(html, /class="figcards"|class="act-list"/);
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
    // figure cards: the same ledger numbers, drawn as instruments — label, total,
    // delta against the previous night, and a real sparkline through the nightly series.
    match(html, /<section class="figcards"/);
    match(html, /<span class="fig-label">Cycles run<\/span><span class="delta-pill">\+4<\/span>/);
    match(html, /<span class="fig-label">Merges recorded<\/span><span class="delta-pill">±0<\/span>/);
    match(html, /<span class="fig-label">Guard refusals<\/span><span class="delta-pill">−2<\/span>/);
    match(html, /<div class="fig-num">24<\/div>/);
    match(html, /<div class="fig-num">6<\/div>/);
    match(html, /<div class="fig-num">2<\/div>/);
    match(html, /class="sparkline" role="img" aria-label="trend across 2 nights, latest 14"/);
    match(html, /\+4 vs\. previous night/);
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

  it("leads with the shift hero and states its phase, cycle and last-cycle time", () => {
    const running = renderStatsSection(emptyLedger, [], null, [], generatedAt, {
      phase: "running", cycleSeq: 12, reportToday: false,
    });
    match(running, /^<div class="card shift-hero running">/);
    match(running, /<span class="pill running"><span class="dot"><\/span>running<\/span>/);
    match(running, /The crew is working tonight — cycle 12, last cycle unknown\./);
    match(running, /<dt>cycle<\/dt><dd>12<\/dd>/);

    const quiet = renderStatsSection(emptyLedger, [], null, [], generatedAt, { phase: "quiet", reportToday: false });
    match(quiet, /^<div class="card shift-hero quiet">/);
    match(quiet, /Quiet — no active shift is running\./);
  });

  it("summarizes a completed shift from the last night's ledger outcomes", () => {
    const night = { date: "2026-12-19", cycles: 14, merged: 3, refused: 1, quotaSkipped: 8, cliFailed: 0, delegatedOpen: 0, idle: 2 };
    const aggregation: NightAggregation = {
      nights: [night],
      totals: { cycles: 14, merged: 3, refused: 1, nights: 1 },
      openIssuesSeries: [],
    };
    const html = renderStatsSection(aggregation, [], null, [], new Date("2026-12-20T07:00:00Z"), {
      phase: "completed", lastCycleAt: "2026-12-20T06:40:00Z", reportToday: true,
    });
    match(html, /<span class="pill completed"><span class="dot"><\/span>completed<\/span>/);
    match(html, /The last shift completed — 14 cycles, 3 merges, 1 guard refusal\./);
    match(html, /<dt>night<\/dt><dd>2026-12-19<\/dd>/);
  });

  it("orders the page shift → outcomes → evidence", () => {
    const aggregation: NightAggregation = {
      nights: [{ date: "2026-12-19", cycles: 10, merged: 2, refused: 1, quotaSkipped: 4, cliFailed: 0, delegatedOpen: 0, idle: 3 }],
      totals: { cycles: 10, merged: 2, refused: 1, nights: 1 },
      openIssuesSeries: [{ at: "2026-12-18T10:00:00Z", count: 20 }, { at: "2026-12-19T10:00:00Z", count: 16 }],
    };
    const timeline: CycleEntry[] = [
      { cycleId: "cyc-20261219-001", at: "2026-12-19T10:00:00Z", outcome: "merged" },
      { cycleId: "cyc-20261219-002", at: "2026-12-19T11:00:00Z", outcome: "refused" },
    ];
    const digest = { date: "2026-12-19", path: "runs/morning-report-2026-12-19.md", elapsedHours: "8", cycles: "12", happened: "ok", needsAttention: [], stats: [] as Array<[string, string]> };
    const html = renderStatsSection(aggregation, timeline, digest, timeline, generatedAt, { phase: "completed", reportToday: true });
    const order = ["shift-hero", "figcards", "morning digest", "debt burndown", "supporting evidence", "shape of each night", "rhythm of the last shift", "activity — newest first"];
    const positions = order.map((label) => html.indexOf(label));
    for (let i = 0; i < positions.length; i++) ok(positions[i] >= 0, `missing ${order[i]}`);
    for (let i = 1; i < positions.length; i++) ok(positions[i - 1] < positions[i], `${order[i - 1]} should precede ${order[i]}`);
  });

  it("keeps empty states honest and in the same order", () => {
    const html = renderStatsSection(emptyLedger, [], null, [], generatedAt);
    const order = ["shift-hero", "the nights in numbers", "morning digest", "supporting evidence", "activity"];
    const positions = order.map((label) => html.indexOf(label));
    for (let i = 0; i < positions.length; i++) ok(positions[i] >= 0, `missing ${order[i]}`);
    for (let i = 1; i < positions.length; i++) ok(positions[i - 1] < positions[i], `${order[i - 1]} should precede ${order[i]}`);
  });
});

describe("console shell typography", () => {
  it("embeds the vendored fonts as data URIs with no external fetch", () => {
    const html = renderPage({
      digest: null,
      escalations: [],
      directions: [],
      activity: [],
      status: null,
      aggregation: emptyLedger,
      timeline: [],
    }, generatedAt);
    ok(html.includes('font-family: "Inter"'), "Inter face embedded");
    ok(html.includes('font-family: "Space Grotesk"'), "Space Grotesk face embedded");
    ok(html.includes('font-family: "JetBrains Mono"'), "JetBrains Mono face embedded");
    ok(html.includes("data:font/woff2;base64,"), "fonts inlined as data URIs");
    match(html, /font-weight: 300 700/);
    match(html, /font-weight: 100 800/);
    match(html, /font-display: swap/);
    match(html, /--sans: "Inter"/);
    match(html, /--display: "Space Grotesk"/);
    match(html, /font-weight: 100 900/);
    match(html, /--mono: "JetBrains Mono"/);
    doesNotMatch(html, /<link[^>]+href="https?:/);
  });
});
