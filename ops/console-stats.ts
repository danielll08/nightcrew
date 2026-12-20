// console-stats.ts — the overview section of the operator console: every number re-read
// from the public ledger, drawn as cards, figures and hand-rolled charts.
import type { NightAggregation, CycleEntry } from "./ledger-activity.ts";
import type { MorningDigest } from "./console-shared.ts";
import { esc, mdLite, relTime } from "./console-shared.ts";
import { svgBurndown, svgOutcomeBars, svgTickTimeline } from "./console-charts.ts";

function deltaHtml(current: number, previous: number | undefined): string {
  // neutral by design: the console reports the delta, it does not grade it — fewer
  // cycles is not bad, fewer refusals is not good; the night they came from decides that.
  if (previous === undefined) return "";
  const d = current - previous;
  if (d === 0) return `<span class="delta flat">±0 vs last night</span>`;
  return `<span class="delta flat">${d > 0 ? "+" : "−"}${Math.abs(d)} vs last night</span>`;
}


function renderFigures(aggregation: NightAggregation): string {
  const t = aggregation.totals;
  if (!t.nights) return "";
  const last = aggregation.nights[aggregation.nights.length - 1];
  const prev = aggregation.nights.length > 1 ? aggregation.nights[aggregation.nights.length - 2] : undefined;
  return `<div class="card">
  <h2>the nights in numbers</h2>
  <div class="sub">counted from the outcome lines of ${t.nights} nightshift ledgers — every figure greppable in <code>runs/</code></div>
  <div class="figures">
    <div class="fig"><b>${t.cycles}</b><span>cycles run${deltaHtml(last?.cycles ?? 0, prev?.cycles)}</span></div>
    <div class="fig"><b>${t.merged}</b><span>merges recorded${deltaHtml(last?.merged ?? 0, prev?.merged)}</span></div>
    <div class="fig"><b>${t.refused}</b><span>refusals by the guard${deltaHtml(last?.refused ?? 0, prev?.refused)}</span></div>
    <div class="fig"><b>${t.nights}</b><span>nights on ledger</span></div>
  </div>
</div>`;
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
  return `<div class="card">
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
  return `<div class="card">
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
  if (!entries.length) return "";
  const rows = collapseActivity(entries)
    .slice(0, 15)
    .map(({ first: e, last, count }) => {
      const action = e.triageAction || "scan";
      const outcomeBadge =
        e.outcome === "merged"
          ? `<span class="badge merged">merged ${e.mergeSha ? e.mergeSha.slice(0, 7) : ""}</span>`
          : e.outcome === "refused"
            ? `<span class="badge refused">refused</span>`
            : e.outcome === "quota-skipped"
              ? `<span class="badge quota">quota</span>`
              : e.outcome === "cli-failed"
                ? `<span class="badge failed">cli failed</span>`
                : e.outcome === "delegated-open"
                  ? `<span class="badge open">working</span>`
                  : `<span class="badge idle">${esc(action)}</span>`;
      const task = e.triageTask ? esc(e.triageTask.length > 100 ? e.triageTask.slice(0, 100) + "…" : e.triageTask) : "";
      const cycleSpan =
        count > 1
          ? `${esc(last.cycleId.replace(/cyc-\d{8}-/, "#"))}–${esc(e.cycleId.replace(/cyc-\d{8}-/, "#"))}`
          : esc(e.cycleId.replace(/cyc-\d{8}-/, "#"));
      const countChip = count > 1 ? `<span class="badge idle">×${count}</span>` : "";
      return `<div class="act-row"><span class="act-when">${relTime(e.at, generatedAt)}</span>${countChip}${outcomeBadge}<span class="act-cycle">${cycleSpan}</span><span class="act-task">${task}</span></div>`;
    })
    .join("");
  return `<div class="card"><h2>activity — newest first</h2>
    <div class="sub">what the crew actually did, re-read from <code>runs/nightshift-*.md</code> every time you open this page</div>
    ${rows}</div>`;
}


function renderDigest(digest: MorningDigest | null): string {
  if (!digest) {
    return `<div class="card empty">no morning report yet — the crew writes <code>runs/morning-report-*.md</code> when a shift completes.<br>run <code>npm run night</code> first; this page renders whatever the ledger holds, nothing more.</div>`;
  }
  return `<div class="card">
    <h2>morning digest — ${esc(digest.date)}</h2>
    <div class="sub"><code>${esc(digest.path)}</code> — written by the crew, rendered as-is</div>
    <div class="digest-prose">${digest.happened ? `<p>${mdLite(digest.happened)}</p>` : ""}</div>
    ${digest.stats.length ? `<div class="digest-stats">${digest.stats.map(([k, v]) => `<span class="spill"><b>${esc(k)}</b> ${esc(v)}</span>`).join("")}</div>` : ""}
  </div>`;
}



export function renderStatsSection(
  aggregation: NightAggregation,
  timeline: CycleEntry[],
  digest: MorningDigest | null,
  activity: CycleEntry[],
  generatedAt: Date,
): string {
  return `${renderFigures(aggregation)}${renderBurndown(aggregation)}${renderOutcomes(aggregation)}${renderShiftStrip(timeline)}${renderDigest(digest)}${renderActivity(activity, generatedAt)}`;
}

// section-owned styles — the shell concatenates them into the page.
export const STATS_CSS = `
.figures { display:flex; gap:10px; padding:8px 0 4px; }
.fig { flex:1; min-width:0; }
.fig b { display:block; font-size:44px; font-weight:260; letter-spacing:-0.03em; line-height:1.05;
  font-variant-numeric:tabular-nums; color:#f2f0ea; }
.fig span { display:block; font-size:11.5px; color:var(--muted); margin-top:7px; }
.fig .delta { font-family:var(--mono); font-size:10px; margin-left:7px; font-weight:600; color:var(--dim); }
.legend { display:flex; flex-wrap:wrap; gap:6px 16px; margin-top:12px; font-size:11.5px; color:var(--muted); }
.legend i { display:inline-block; width:8px; height:8px; border-radius:3px; margin-right:6px; vertical-align:0; }
/* ---------- digest ---------- */
.digest-prose { max-width:68ch; font-size:14px; color:#c9cdd8; }
.digest-prose p { margin:10px 0; }
.digest-stats { display:flex; flex-wrap:wrap; gap:7px; margin-top:14px; }
.spill { font-family:var(--mono); font-size:10.5px; color:var(--muted); background:var(--surface-2);
  padding:4px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.03); }
.spill b { color:var(--text); font-weight:560; }
/* ---------- activity feed ---------- */
.act-row { display:flex; align-items:baseline; gap:10px; padding:6.5px 2px; font-size:12.5px;
  border-bottom:1px solid rgba(255,255,255,0.04); font-family:var(--mono); }
.act-row:last-child { border-bottom:none; }
.act-when { color:var(--dim); flex:none; width:70px; font-size:10.5px; }
.act-cycle { color:var(--muted); flex:none; font-size:10.5px; }
.act-task { color:#b6bdcc; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11.5px; }
.badge { flex:none; font-size:9.5px; font-weight:700; padding:2.5px 8px; border-radius:7px; letter-spacing:0.02em; }
.badge.merged { background:var(--accent-soft); color:var(--accent); }
.badge.refused { background:var(--red-soft); color:var(--red); }
.badge.quota { background:var(--amber-soft); color:var(--amber); }
.badge.failed { background:var(--red-soft); color:var(--red); }
.badge.open { background:var(--blue-soft); color:var(--blue); }
.badge.idle { background:rgba(152,161,179,0.09); color:var(--muted); }
`;
