// console-stats.ts — the overview section of the operator console: every number re-read
// from the public ledger, drawn as a shift hero, figures, digest and hand-rolled charts.
// The reading order is the night watch's: the shift, the outcomes, then the evidence.
import type { NightAggregation, CycleEntry, ShiftStatus } from "./ledger-activity.ts";
import type { MorningDigest } from "./console-shared.ts";
import { esc, mdLite, relTime, codeifyPaths } from "./console-shared.ts";
import { svgBurndown, svgOutcomeBars, svgTickTimeline, svgSparkline } from "./console-charts.ts";

function deltaHtml(current: number, previous: number | undefined): string {
  // neutral by design: the console reports the delta, it does not grade it — fewer
  // cycles is not bad, fewer refusals is not good; the night they came from decides that.
  if (previous === undefined) return "";
  const d = current - previous;
  if (d === 0) return `<span class="delta flat">±0 vs last night</span>`;
  return `<span class="delta flat">${d > 0 ? "+" : "−"}${Math.abs(d)} vs last night</span>`;
}


function renderShiftHero(
  status: ShiftStatus | null,
  aggregation: NightAggregation,
  generatedAt: Date,
  awaiting = 0,
  digest: MorningDigest | null = null,
): string {
  const phase = status?.phase ?? "quiet";
  const pill =
    phase === "running"
      ? `<span class="pill running"><span class="dot"></span>running</span>`
      : phase === "completed"
        ? `<span class="pill completed"><span class="dot"></span>completed</span>`
        : `<span class="pill"><span class="dot"></span>quiet</span>`;

  let display = "";
  let lead = "";
  let facts = "";
  let dial = "";
  if (phase === "running") {
    const seq = status?.cycleSeq ?? "?";
    const last = status?.lastCycleAt ? relTime(status.lastCycleAt, generatedAt) : "unknown";
    display = "The crew is working tonight.";
    lead = `The crew is working tonight — cycle ${seq}, last cycle ${last}.`;
    facts = `<dl class="hero-facts">
      <div><dt>cycle</dt><dd>${esc(String(seq))}</dd></div>
      <div><dt>last cycle</dt><dd>${esc(last)}</dd></div>
    </dl>`;
    dial = `<div class="hero-dial" aria-label="cycle ${esc(String(seq))}">
      <svg class="hero-ring" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" stroke-opacity="0.14" stroke-width="1.5"/><circle cx="60" cy="60" r="47" fill="none" stroke="currentColor" stroke-opacity="0.07" stroke-width="1"/></svg>
      <div class="hero-dial-inner"><span class="hero-dial-label">cycle</span><span class="hero-dial-num">${esc(String(seq))}</span><span class="hero-dial-sub">last cycle<br>${esc(last)}</span></div>
    </div>`;
  } else if (phase === "completed") {
    const night = aggregation.nights[aggregation.nights.length - 1];
    const last = status?.lastCycleAt ? relTime(status.lastCycleAt, generatedAt) : "";
    const nightCopy = night
      ? `${night.cycles} cycle${night.cycles === 1 ? "" : "s"}, ${night.merged} merge${night.merged === 1 ? "" : "s"}, ${night.refused} guard refusal${night.refused === 1 ? "" : "s"}`
      : "its outcome lands in the ledger as it is recorded";
    display = "The last shift completed.";
    lead = night
      ? `The last shift completed — ${nightCopy}.`
      : "The last shift completed — its outcome lands in the ledger as it is recorded.";
    facts = `<dl class="hero-facts">
      ${last ? `<div><dt>last cycle</dt><dd>${esc(last)}</dd></div>` : ""}
      ${night ? `<div><dt>night</dt><dd>${esc(night.date)}</dd></div>` : ""}
    </dl>`;
    if (night) {
      dial = `<div class="hero-dial" aria-label="${night.cycles} cycles">
        <svg class="hero-ring" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" stroke-opacity="0.14" stroke-width="1.5"/><circle cx="60" cy="60" r="47" fill="none" stroke="currentColor" stroke-opacity="0.07" stroke-width="1"/></svg>
        <div class="hero-dial-inner"><span class="hero-dial-label">cycles</span><span class="hero-dial-num">${esc(String(night.cycles))}</span><span class="hero-dial-sub">${esc(night.date)}</span></div>
      </div>`;
    }
  } else {
    display = "Quiet — no active shift.";
    lead = `Quiet — no active shift is running. Start one with <code>npm run night</code>.`;
    const last = status?.lastCycleAt ? relTime(status.lastCycleAt, generatedAt) : "";
    facts = last
      ? `<dl class="hero-facts"><div><dt>last cycle</dt><dd>${esc(last)}</dd></div></dl>`
      : "";
  }

  // the operator's next action, surfaced as the hero's primary button —
  // honest: it counts what is genuinely unanswered in the ledger.
  const cta = awaiting > 0
    ? `<div class="hero-ctas"><a class="hero-cta" href="#/chat">${awaiting} awaiting you <span aria-hidden="true">→</span></a>${digest ? `<span class="hero-report">morning report ${esc(digest.date)}</span>` : ""}</div>`
    : digest ? `<div class="hero-ctas"><span class="hero-report">morning report ${esc(digest.date)}</span></div>` : "";

  return `<div class="card shift-hero ${phase}">
    <div class="hero-body">
      <div class="hero-main">
        <div class="hero-head">${pill}</div>
        <h2 class="hero-display">${esc(display)}</h2>
        <p class="hero-lead">${lead}</p>
        ${cta}
        ${facts}
      </div>
      ${dial}
    </div>
  </div>`;
}


function figIcon(kind: string): string {
  // thin-stroke instrument glyphs — each figure card carries its own mark.
  const paths: Record<string, string> = {
    cycles: '<path d="M3 12h4l2.5-6 4 12 2.5-6h5" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
    merges: '<path d="M5 5v6a4 4 0 0 0 4 4h6" stroke-width="1.7" stroke-linecap="round"/><circle cx="5" cy="5" r="1.8" stroke-width="1.5"/><circle cx="19" cy="15" r="1.8" stroke-width="1.5"/>',
    refusals: '<path d="M12 3l7 3v5c0 4.5-3 7.8-7 10-4-2.2-7-5.5-7-10V6z" stroke-width="1.7" stroke-linejoin="round"/>',
    nights: '<path d="M19 13.5A7.5 7.5 0 1 1 10.5 5a6 6 0 0 0 8.5 8.5z" stroke-width="1.7" stroke-linejoin="round"/>',
  };
  return `<span class="fig-icon fig-icon-${kind}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor">${paths[kind] || ""}</svg></span>`;
}

function deltaPill(current: number, previous: number | undefined): string {
  // neutral by design: the console reports the delta, it does not grade it — fewer
  // cycles is not bad, fewer refusals is not good; the night they came from decides that.
  if (previous === undefined) return "";
  const d = current - previous;
  const txt = d === 0 ? "±0" : `${d > 0 ? "+" : "−"}${Math.abs(d)}`;
  return `<span class="delta-pill">${txt}</span>`;
}

function deltaCaption(current: number, previous: number | undefined): string {
  if (previous === undefined) return `<div class="fig-cap">first nights on ledger</div>`;
  const d = current - previous;
  return `<div class="fig-cap">${d === 0 ? "±0" : `${d > 0 ? "+" : "−"}${Math.abs(d)}`} vs. previous night</div>`;
}

function renderFigures(aggregation: NightAggregation, timeline: CycleEntry[]): string {
  const t = aggregation.totals;
  if (!t.nights) return `<div class="card">
  <h2>the nights in numbers</h2>
  <p class="stats-empty"><strong>No nights on ledger yet.</strong> Cycle, merge, and refusal totals appear here once a shift records an outcome in <code>runs/</code>.</p>
  <p class="stats-empty">Charts need recorded outcomes, two measured Sonar scans for an issue trend, or two cycles for a shift timeline.</p>
</div>`;
  const last = aggregation.nights[aggregation.nights.length - 1];
  const prev = aggregation.nights.length > 1 ? aggregation.nights[aggregation.nights.length - 2] : undefined;
  const series = {
    cycles: aggregation.nights.map((n) => n.cycles),
    merged: aggregation.nights.map((n) => n.merged),
    refused: aggregation.nights.map((n) => n.refused),
  };
  const nightSquares = aggregation.nights.map((n) => {
    const merges = n.merged > 0 ? `, ${n.merged} merged` : "";
    return `<span class="night-sq" title="${esc(n.date)} — ${n.cycles} cycles${merges}"></span>`;
  }).join("");
  return `<section class="figcards" aria-label="the nights in numbers">
  <div class="figcard">
    <div class="figcard-top">${figIcon("cycles")}<span class="fig-label">Cycles run</span>${deltaPill(last?.cycles ?? 0, prev?.cycles)}</div>
    <div class="fig-num">${t.cycles}</div>
    ${svgSparkline(series.cycles, "var(--accent)")}
    ${deltaCaption(last?.cycles ?? 0, prev?.cycles)}
  </div>
  <div class="figcard">
    <div class="figcard-top">${figIcon("merges")}<span class="fig-label">Merges recorded</span>${deltaPill(last?.merged ?? 0, prev?.merged)}</div>
    <div class="fig-num">${t.merged}</div>
    ${svgSparkline(series.merged, "#a78bfa")}
    ${deltaCaption(last?.merged ?? 0, prev?.merged)}
  </div>
  <div class="figcard">
    <div class="figcard-top">${figIcon("refusals")}<span class="fig-label">Guard refusals</span>${deltaPill(last?.refused ?? 0, prev?.refused)}</div>
    <div class="fig-num">${t.refused}</div>
    ${svgSparkline(series.refused, "var(--amber)")}
    ${deltaCaption(last?.refused ?? 0, prev?.refused)}
  </div>
  <div class="figcard">
    <div class="figcard-top">${figIcon("nights")}<span class="fig-label">Nights on ledger</span></div>
    <div class="fig-num">${t.nights}</div>
    <div class="night-squares">${nightSquares}</div>
    <div class="fig-cap">${esc(aggregation.nights[0]?.date ?? "")} – ${esc(last?.date ?? "")}</div>
  </div>
</section>
${aggregation.openIssuesSeries.length < 2 ? "" : ""}${timeline.length < 2 ? "" : ""}`;
}


function renderBurndown(aggregation: NightAggregation): string {
  const svg = svgBurndown(aggregation.openIssuesSeries);
  if (!svg) return "";
  const cur = aggregation.openIssuesSeries[aggregation.openIssuesSeries.length - 1]?.count;
  return `<div class="card">
  <h2>debt burndown</h2>
  <div class="sub">sonar open issues at each measuring scan — degraded scans are excluded, because a broken thermometer is not a measurement. the rise on 12-18 is not new debt: the regexes were always there — they entered sonar's scope after the crew fixed the critical security hotspot. now at <b style="color:var(--accent)">${cur}</b>.</div>
  ${svg}
</div>`;
}


function renderOutcomes(aggregation: NightAggregation): string {
  const svg = svgOutcomeBars(aggregation.nights);
  if (!svg) return "";
  return `<div class="card evidence">
  <h2>shape of each night</h2>
  <div class="sub">what the cycles came to — merges in accent, the rest muted. the amber nights are the quota wall, recorded honestly.</div>
  ${svg}
  <div class="legend">
    <span><i style="background:var(--accent)"></i>merged</span>
    <span><i style="background:var(--red);opacity:0.55"></i>refused</span>
    <span><i style="background:var(--amber);opacity:0.6"></i>quota-capped</span>
    <span><i style="background:var(--muted);opacity:0.3"></i>idle / waiting</span>
  </div>
</div>`;
}


function renderShiftStrip(timeline: CycleEntry[]): string {
  const svg = svgTickTimeline(timeline);
  if (!svg) return "";
  const merges = timeline.filter((e) => e.outcome === "merged").length;
  return `<div class="card evidence">
  <h2>rhythm of the last shift</h2>
  <div class="sub">one tick per cycle, left to right — taller green ticks are the ${merges} merge${merges === 1 ? "" : "s"} that landed. hover a tick for its cycle.</div>
  ${svg}
</div>`;
}


function collapseActivity(entries: CycleEntry[]): Array<{ first: CycleEntry; last: CycleEntry; count: number }> {
  // collapse consecutive rows that tell the exact same story (same outcome, same task) —
  // a night stuck against a quota wall is one row saying "×18", not eighteen identical rows.
  // nothing is hidden: the count and the cycle span stay on the row.
  const groups: Array<{ first: CycleEntry; last: CycleEntry; count: number }> = [];
  for (const e of entries) {
    const top = groups[groups.length - 1];
    if (top && top.first.outcome === e.outcome && (top.first.triageTask || "") === (e.triageTask || "")) {
      top.last = e;
      top.count += 1;
    } else {
      groups.push({ first: e, last: e, count: 1 });
    }
  }
  return groups;
}


function renderActivity(entries: CycleEntry[], generatedAt: Date): string {
  if (!entries.length) return `<div class="card evidence">
    <h2>activity</h2>
    <p class="stats-empty"><strong>No cycles recorded yet.</strong> As the shift runs, this feed shows each cycle’s outcome and the task the crew chose.</p>
  </div>`;
  const groups = collapseActivity(entries);
  const visibleGroups = groups.slice(0, 15);
  const rows = visibleGroups
    .map(({ first: e, last, count }) => {
      const action = e.triageAction || "scan";
      const outcomeBadge =
        e.outcome === "merged"
          ? `<span class="badge merged">merged${e.mergeSha ? ` ${esc(e.mergeSha.slice(0, 7))}` : ""}</span>`
          : e.outcome === "refused"
            ? `<span class="badge refused">refused</span>`
            : e.outcome === "quota-skipped"
              ? `<span class="badge quota">quota</span>`
              : e.outcome === "cli-failed"
                ? `<span class="badge failed">cli failed</span>`
                : e.outcome === "delegated-open"
                  ? `<span class="badge open">working</span>`
                  : `<span class="badge idle">${esc(action)}</span>`;
      const task = esc(e.triageTask || "");
      const cycleSpan =
        count > 1
          ? `${esc(last.cycleId.replace(/cyc-\d{8}-/, "#"))}–${esc(e.cycleId.replace(/cyc-\d{8}-/, "#"))}`
          : esc(e.cycleId.replace(/cyc-\d{8}-/, "#"));
      const countChip = count > 1 ? ` <span class="act-count" aria-label="${count} cycles">×${count}</span>` : "";
      return `<li class="act-row">
        <time class="act-when" datetime="${esc(e.at)}" title="${esc(e.at)}">${relTime(e.at, generatedAt)}</time>
        <span class="act-cycle">${cycleSpan}${countChip}</span>
        <span class="act-outcome">${outcomeBadge}</span>
        ${task ? `<span class="act-task" tabindex="0" title="${task}">${task}</span>` : ""}
      </li>`;
    })
    .join("");
  return `<div class="card evidence"><h2>activity — newest first</h2>
    <div class="sub">Consecutive cycles with the same outcome and task share a row.${groups.length > visibleGroups.length ? ` Showing ${visibleGroups.length} of ${groups.length} groups across the ${entries.length} most recent cycles.` : ""}</div>
    <ul class="act-list" role="list">${rows}</ul>
  </div>`;
}


function renderDigest(digest: MorningDigest | null): string {
  if (!digest) {
    return `<div class="card">
      <h2>morning digest</h2>
      <p class="stats-empty">There is <strong>no morning report yet</strong>. The crew writes the digest in <code>runs/morning-report-*.md</code> after a shift completes. Start a shift with <code>npm run night</code>.</p>
    </div>`;
  }
  return `<div class="card">
    <h2>morning digest — ${esc(digest.date)}</h2>
    <div class="sub"><code>${esc(digest.path)}</code></div>
    ${digest.happened ? `<div class="digest-prose"><p>${mdLite(codeifyPaths(digest.happened))}</p></div>` : `<p class="stats-empty">This report has no overnight narrative. The source file above contains the full report.</p>`}
    ${digest.stats.length ? `<dl class="digest-stats">${digest.stats.map(([k, v]) => v
      ? `<div class="spill"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`
      : `<div class="spill"><dt>${esc(k)}</dt><dd class="stats-unreported">Not reported</dd></div>`).join("")}</dl>` : ""}
  </div>`;
}



export function renderStatsSection(
  aggregation: NightAggregation,
  timeline: CycleEntry[],
  digest: MorningDigest | null,
  activity: CycleEntry[],
  generatedAt: Date,
  status: ShiftStatus | null = null,
  awaiting = 0,
): string {
  return `${renderShiftHero(status, aggregation, generatedAt, awaiting, digest)}${renderFigures(aggregation, timeline)}${renderDigest(digest)}${renderBurndown(aggregation)}<div class="tail-label">supporting evidence</div>${renderOutcomes(aggregation)}${renderShiftStrip(timeline)}${renderActivity(activity, generatedAt)}`;
}

// section-owned styles — the shell concatenates them into the page.
export const STATS_CSS = `
#view-stats .card {
  position: relative;
  padding: 22px 24px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  margin: 0 0 14px;
  box-shadow: var(--card-shadow);
}
#view-stats .card h2 {
  font: 600 17px/1.3 var(--sans);
  letter-spacing: -0.02em;
  color: var(--text);
  margin: 0 0 6px;
  text-wrap: balance;
}
#view-stats .card .sub { margin-bottom: 16px; overflow-wrap: anywhere; font-size: 13px; line-height: 1.65; }
#view-stats code { font-family: var(--mono); }
#view-stats .sub code { color: inherit; }

/* The shift: the first thing a tired human reads at 7AM. */
#view-stats .card.shift-hero {
  padding: 26px 26px 24px;
  margin-bottom: 16px;
  border-color: var(--line-strong);
  border-radius: 16px;
  background:
    radial-gradient(ellipse 70% 120% at 85% -10%, rgb(95 211 147 / 7%), transparent 62%),
    linear-gradient(180deg, #101a22, var(--surface) 68%);
}
.shift-hero .hero-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  margin-bottom: 11px;
}
#view-stats .shift-hero h2 {
  margin: 0;
  font: 600 12px/1.3 var(--sans);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}
.shift-hero .hero-lead {
  margin: 0;
  max-width: 46ch;
  font: 500 clamp(19px, 2.4vw, 24px)/1.32 var(--sans);
  letter-spacing: -0.025em;
  color: var(--text);
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.shift-hero.quiet .hero-lead { color: var(--muted); font-size: clamp(17px, 2vw, 20px); }
.shift-hero .hero-lead code { font-family: var(--mono); font-size: 0.82em; color: var(--accent); }
.hero-facts {
  display: flex; flex-wrap: wrap; gap: 8px 24px;
  margin: 18px 0 0; padding-top: 14px;
  border-top: 1px solid var(--line);
}
.hero-facts div { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.hero-facts dt {
  color: var(--muted); font: 600 10px/1.4 var(--mono);
  letter-spacing: 0.07em; text-transform: uppercase;
}
.hero-facts dd {
  margin: 0; color: var(--text); font: 500 13px/1.4 var(--mono);
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}

/* Ledger totals */
.figures {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px; margin: 0;
}
.fig {
  min-width: 0; padding-top: 13px;
  border-top: 1px solid color-mix(in srgb, var(--text) 13%, transparent);
}
.fig:first-child { border-top-color: color-mix(in srgb, var(--accent) 44%, transparent); }
.fig dt {
  color: var(--muted); font: 600 10px/1.4 var(--mono);
  letter-spacing: 0.07em; text-transform: uppercase;
}
.fig dd { margin: 4px 0 0; }
.fig b {
  display: block; font-size: clamp(34px, 3.6vw, 48px); font-weight: 300;
  letter-spacing: -0.03em; line-height: 1.02; font-family: var(--mono);
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.fig .delta {
  display: block; margin-top: 7px; color: var(--muted);
  font-family: var(--mono); font-size: 11px; font-variant-numeric: tabular-nums;
}
#view-stats .legend {
  display: flex; flex-wrap: wrap; gap: 7px 16px; margin-top: 14px;
  color: var(--muted); font-family: var(--mono); font-size: 11px;
}
#view-stats .legend i {
  display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px;
}
.stats-empty {
  max-width: 60ch; margin: 8px 0 0; color: var(--muted); font-size: 14px; line-height: 1.65;
  overflow-wrap: anywhere;
}
.stats-empty strong { color: var(--text); }

/* Morning report */
.digest-prose { max-width: 66ch; font-size: 14.5px; line-height: 1.7; overflow-wrap: anywhere; }
.digest-prose p { margin: 0; }
.digest-prose p + p { margin-top: 1em; }
.digest-prose strong { font-weight: 650; }
.digest-prose code { font-family: var(--mono); font-size: 12.5px; }
.digest-stats {
  display: flex; flex-wrap: wrap; gap: 8px; margin: 24px 0 0; padding-top: 16px;
  border-top: 1px solid color-mix(in srgb, var(--text) 13%, transparent);
}
#view-stats .spill {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 1px 8px;
  min-width: 0; max-width: 100%; padding: 5px 10px; border-radius: 8px;
  background: var(--surface-2); font-size: 12px; color: var(--muted); overflow-wrap: anywhere;
}
#view-stats .spill dd {
  margin: 0; color: var(--text); font-family: var(--mono); font-size: 11px;
}
#view-stats .spill .stats-unreported { color: var(--muted); font-family: inherit; }

/* Supporting evidence: quieter than the outcomes above it. */
.tail-label {
  margin: 30px 2px 10px;
  color: var(--dim);
  font: 600 10.5px/1.4 var(--mono);
  letter-spacing: 0.09em;
  text-transform: uppercase;
}
#view-stats .card.evidence {
  padding: 18px 2px;
  background: transparent;
  border: 1px solid transparent;
  border-top: 1px solid var(--line);
  border-radius: 0;
  margin: 0;
  box-shadow: none;
}
#view-stats .card.evidence:last-child { border-bottom: 1px solid var(--line); }
#view-stats .card.evidence h2 {
  font: 600 12px/1.3 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  margin: 0 0 6px;
}
#view-stats .card.evidence .sub { font-size: 12px; margin-bottom: 12px; }

/* Recent cycle ledger */
.act-list {
  list-style: none; margin: 0; padding: 0;
  border-top: 1px solid color-mix(in srgb, var(--text) 13%, transparent);
}
.act-row {
  display: grid; grid-template-columns: 8ch 16ch 15ch minmax(0, 1fr);
  align-items: baseline; gap: 5px 12px; padding: 10px 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--text) 8%, transparent);
  font: 12px/1.45 var(--mono);
}
.act-row:last-child { border-bottom: 0; }
.act-row:hover, .act-row:focus-within { background: var(--surface-2); }
.act-when, .act-cycle { color: var(--muted); }
.act-count { color: var(--text); }
.act-outcome { font-family: var(--mono); }
.act-task {
  min-width: 0; overflow: hidden; white-space: nowrap; color: var(--text);
  mask-image: linear-gradient(to right, black calc(100% - 18px), transparent);
}
.act-row:hover .act-task, .act-task:focus {
  white-space: normal; overflow-wrap: anywhere; mask-image: none;
}
.act-task:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }
#view-stats .badge {
  display: inline-block; border-radius: 999px; padding: 2px 8px;
  font-family: var(--mono); font-size: 10.5px; font-weight: 600; line-height: 1.4;
  white-space: nowrap; letter-spacing: 0.01em;
}
#view-stats .badge.merged { background: var(--accent-soft); color: var(--accent); }
#view-stats .badge.refused, #view-stats .badge.failed { background: var(--red-soft); color: var(--red); }
#view-stats .badge.quota { background: var(--amber-soft); color: var(--amber); }
#view-stats .badge.open { background: var(--blue-soft); color: var(--blue); }
#view-stats .badge.idle { background: var(--surface-3); color: var(--muted); }

@media (max-width: 1000px) {
  .figures { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  #view-stats .card { padding: 18px 16px; border-radius: 12px; }
  #view-stats .card.shift-hero { padding: 20px 18px; border-radius: 14px; }
  #view-stats .card.evidence { padding: 16px 0; border-radius: 0; }
  .shift-hero .hero-lead { font-size: clamp(18px, 5.5vw, 22px); }
  .fig b { font-size: clamp(30px, 10vw, 38px); }
  .act-row {
    grid-template-columns: max-content minmax(0, 1fr) max-content;
    column-gap: 8px; padding-inline: 0;
  }
  .act-task { grid-column: 1 / -1; white-space: normal; overflow-wrap: anywhere; mask-image: none; }
}

/* ============================================================
   Reference-adapted hero: display headline + cycle dial + CTA
   ============================================================ */
.shift-hero .hero-body { display:flex; align-items:center; gap:28px; }
.shift-hero .hero-main { flex:1; min-width:0; }
.shift-hero .hero-head { margin-bottom:14px; }
#view-stats .card.shift-hero h2.hero-display {
  font:650 clamp(30px, 3.6vw, 44px)/1.08 var(--display) !important;
  letter-spacing:-0.03em !important;
  text-transform:none !important;
  color:var(--text);
  margin:0 0 10px;
  text-wrap:balance;
  max-width:16ch;
}
.shift-hero .hero-display::after { content:none; }
.shift-hero .hero-lead { font-size:14px; color:var(--muted); max-width:56ch; margin:0 0 14px; }
.shift-hero .hero-lead code { font-family:var(--mono); }

/* the dial: the cycle numeral as a ringed instrument on the hero's right */
.hero-dial {
  position:relative; flex:none; width:clamp(120px, 14vw, 170px); aspect-ratio:1;
  display:grid; place-items:center;
  color:var(--accent);
}
.hero-dial .hero-ring { position:absolute; inset:0; width:100%; height:100%; }
.hero-dial-inner { text-align:center; display:flex; flex-direction:column; align-items:center; gap:3px; }
.hero-dial-label {
  font:600 9.5px/1 var(--mono); letter-spacing:0.16em; text-transform:uppercase;
  color:var(--dim);
}
.hero-dial-num {
  font:300 clamp(38px, 4.6vw, 58px)/1 var(--mono); letter-spacing:-0.03em;
  color:var(--accent); font-variant-numeric:tabular-nums;
  text-shadow:0 0 22px rgb(95 211 147 / 14%);
}
.hero-dial-sub {
  font:500 10px/1.4 var(--mono); letter-spacing:0.02em;
  color:var(--muted);
}

/* the primary action: what the operator must do next, in phosphor */
.hero-ctas { display:flex; align-items:center; gap:14px; flex-wrap:wrap; margin:4px 0 14px; }
.hero-cta {
  display:inline-flex; align-items:center; gap:8px;
  background:var(--accent); color:#08120a;
  font:650 13.5px/1 var(--sans);
  padding:11px 18px; border-radius:99px;
  text-decoration:none;
  transition:filter 150ms ease-out, transform 150ms ease-out;
  box-shadow:0 2px 14px rgb(95 211 147 / 22%);
}
.hero-cta:hover { filter:brightness(1.09); transform:translateY(-1px); }
.hero-report { font:500 11.5px/1 var(--mono); color:var(--dim); }

/* old hero-display numeral block superseded by the dial */
.shift-hero .hero-facts { margin-top:6px; }

/* ============================================================
   Figure cards: one instrument per card — icon, numeral, sparkline
   ============================================================ */
.figcards {
  display:grid; grid-template-columns:repeat(4, 1fr); gap:14px;
  margin:0 0 14px;
}
.figcard {
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:14px;
  padding:16px 18px 14px;
  box-shadow:var(--card-shadow);
  display:flex; flex-direction:column; gap:8px;
  min-width:0;
}
.figcard-top { display:flex; align-items:center; gap:8px; }
.fig-icon {
  width:22px; height:22px; flex:none;
  display:inline-flex; align-items:center; justify-content:center;
  border-radius:6px;
  background:rgb(95 211 147 / 10%);
  color:var(--accent);
}
.fig-icon svg { width:13px; height:13px; }
.fig-icon-merges { background:rgb(167 139 250 / 10%); color:#a78bfa; }
.fig-icon-refusals { background:rgb(217 179 116 / 12%); color:var(--amber); }
.fig-icon-nights { background:rgb(143 175 207 / 12%); color:var(--blue, #8fafcf); }
.fig-label {
  font:500 12px/1.2 var(--sans); color:var(--muted);
  flex:1; min-width:0;
  overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
}
.delta-pill {
  font:600 10px/1 var(--mono); font-variant-numeric:tabular-nums;
  color:var(--muted);
  background:rgb(175 195 226 / 8%);
  border:1px solid var(--line);
  padding:3px 7px; border-radius:99px;
  flex:none;
}
.fig-num {
  font:300 clamp(34px, 3.4vw, 46px)/1 var(--mono);
  letter-spacing:-0.03em; color:var(--text);
  font-variant-numeric:tabular-nums;
}
.figcard .sparkline { margin-top:2px; }
.fig-cap {
  font:500 10.5px/1.3 var(--mono); color:var(--dim);
  letter-spacing:0.01em;
}
.night-squares { display:flex; gap:5px; padding:8px 0 6px; flex-wrap:wrap; }
.night-sq {
  width:16px; height:16px; border-radius:4px;
  background:color-mix(in srgb, var(--accent) 55%, var(--surface-3));
  box-shadow:inset 0 1px 0 rgb(230 240 235 / 8%);
}

@media (max-width: 1100px) {
  .figcards { grid-template-columns:repeat(2, 1fr); }
}
@media (max-width: 720px) {
  .shift-hero .hero-body { flex-direction:column; align-items:flex-start; gap:14px; }
  .hero-dial { align-self:center; }
}
@media (max-width: 520px) {
  .figcards { grid-template-columns:1fr; }
}

`;
