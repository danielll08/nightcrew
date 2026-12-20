// console-charts.ts — hand-rolled SVG builders for the operator console. Zero-dep by
// principle: every chart is a deterministic string of geometry computed from ledger
// data. No animation, no framework, no invented points — missing data is a gap.
import type { NightAggregate } from "./ledger-activity.ts";
import type { CycleEntry } from "./ledger-activity.ts";

const FONT = `font-family="ui-monospace, SFMono-Regular, Menlo, monospace"`;

export interface BurndownPoint {
  at: string;
  count: number;
}

// Step-line of open Sonar issues over time. Steps because the count is a state, not a
// sample — it holds its value until the next scan says otherwise. The current value
// carries the accent and a label; everything else stays quiet.
export function svgBurndown(series: BurndownPoint[], width = 640, height = 150): string {
  if (series.length < 2) return "";
  const padL = 30;
  const padR = 44;
  const padT = 14;
  const padB = 20;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const t0 = new Date(series[0].at).getTime();
  const t1 = new Date(series[series.length - 1].at).getTime();
  const span = Math.max(t1 - t0, 1);
  const maxV = Math.max(...series.map((p) => p.count), 1);
  const x = (at: string) => padL + ((new Date(at).getTime() - t0) / span) * w;
  const y = (v: number) => padT + h - (v / maxV) * h;

  let d = `M ${x(series[0].at).toFixed(1)} ${y(series[0].count).toFixed(1)}`;
  for (let i = 1; i < series.length; i++) {
    // step-after: horizontal at the previous value, then vertical to the new one
    d += ` H ${x(series[i].at).toFixed(1)} V ${y(series[i].count).toFixed(1)}`;
  }
  const lastX = x(series[series.length - 1].at);
  const lastY = y(series[series.length - 1].count);
  const areaD = `${d} L ${lastX.toFixed(1)} ${(padT + h).toFixed(1)} L ${x(series[0].at).toFixed(1)} ${(padT + h).toFixed(1)} Z`;

  // annotate the largest upward jump, when there is one worth annotating — in the production
  // ledger that is the moment sonar's measuring scope widened after the security fix.
  let jumpX = 0;
  let jumpSize = 0;
  for (let i = 1; i < series.length; i++) {
    const delta = series[i].count - series[i - 1].count;
    if (delta > jumpSize) {
      jumpSize = delta;
      jumpX = x(series[i].at);
    }
  }
  const annotation =
    jumpSize >= 5
      ? `<line x1="${jumpX.toFixed(1)}" y1="${padT}" x2="${jumpX.toFixed(1)}" y2="${padT + h}" stroke="currentColor" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="2.5 3.5"/>
  <text x="${(jumpX + 5).toFixed(1)}" y="${padT + 9}" font-size="8.5" fill="currentColor" fill-opacity="0.65" ${FONT}>scope widens — not new debt</text>`
      : "";

  const ticks = [0, 0.5, 1].map((f) => {
    const v = Math.round(maxV * f);
    const yy = y(v);
    return `<line x1="${padL}" y1="${yy.toFixed(1)}" x2="${(padL + w).toFixed(1)}" y2="${yy.toFixed(1)}" stroke="currentColor" stroke-opacity="${f === 0 ? 0.18 : 0.07}" stroke-width="1"/>
    <text x="${padL - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="currentColor" fill-opacity="0.55" ${FONT}>${v}</text>`;
  }).join("");

  const dateLabel = (iso: string) => iso.slice(5, 10);
  return `<svg viewBox="0 0 ${width} ${height}" class="chart" role="img" aria-label="open issues over time">
  <defs><linearGradient id="bd-fade" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="currentColor" stop-opacity="0.14" class="burndown-area"/>
    <stop offset="100%" stop-color="currentColor" stop-opacity="0" class="burndown-area"/>
  </linearGradient></defs>
  <path d="${areaD}" fill="url(#bd-fade)"/>
  ${ticks}
  ${annotation}
  <path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" class="burndown-line"/>
  <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="6.5" fill="currentColor" fill-opacity="0.14" class="burndown-area"/>
  <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="3.2" class="burndown-dot"/>
  <text x="${Math.min(lastX + 7, width - 30).toFixed(1)}" y="${(lastY + 3).toFixed(1)}" font-size="11" font-weight="700" class="burndown-num" ${FONT}>${series[series.length - 1].count}</text>
  <text x="${padL}" y="${(height - 5).toFixed(1)}" font-size="9" fill="currentColor" fill-opacity="0.5" ${FONT}>${dateLabel(series[0].at)}</text>
  <text x="${(padL + w).toFixed(1)}" y="${(height - 5).toFixed(1)}" text-anchor="end" font-size="9" fill="currentColor" fill-opacity="0.5" ${FONT}>${dateLabel(series[series.length - 1].at)}</text>
</svg>`;
}

// Composition of each night: one horizontal stacked bar per night, segments sized by
// outcome count. Merges carry the accent; the rest of the palette stays muted — the
// honest shape of the night (including the paralysis) is visible at a glance.
export function svgOutcomeBars(nights: NightAggregate[], width = 640): string {
  if (!nights.length) return "";
  const rowH = 30;
  const padL = 52;
  const padR = 42;
  const padT = 4;
  const height = padT + nights.length * rowH + 4;
  const w = width - padL - padR;
  const maxTotal = Math.max(...nights.map((n) => n.cycles), 1);

  const rows = nights
    .map((n, i) => {
      const y = padT + i * rowH + 5;
      const barH = 15;
      const scale = (v: number) => (v / maxTotal) * w;
      let cx = padL;
      const segs: string[] = [];
      const seg = (v: number, cls: string) => {
        if (v <= 0) return;
        const sw = scale(v);
        segs.push(`<rect x="${cx.toFixed(1)}" y="${y}" width="${sw.toFixed(1)}" height="${barH}" rx="2.5" class="${cls}"/>`);
        cx += sw;
      };
      seg(n.merged, "ob-merged");
      seg(n.refused, "ob-refused");
      seg(n.quotaSkipped, "ob-quota");
      seg(n.cliFailed, "ob-failed");
      seg(n.delegatedOpen + n.idle, "ob-idle");
      const label = `${n.date.slice(5)}`;
      const counts = `${n.merged}m ${n.refused}r`;
      return `<text x="${padL - 8}" y="${y + barH - 3.5}" text-anchor="end" font-size="9.5" fill="currentColor" fill-opacity="0.6" ${FONT}>${label}</text>
${segs.join("\n")}
<text x="${(padL + scale(n.cycles) + 6).toFixed(1)}" y="${y + barH - 3.5}" font-size="9" fill="currentColor" fill-opacity="0.5" ${FONT}>${counts}</text>`;
    })
    .join("\n");
  return `<svg viewBox="0 0 ${width} ${height}" class="chart" role="img" aria-label="outcomes per night">
${rows}
</svg>`;
}

// One tick per cycle of the last shift along a time axis — the rhythm of the night.
// Tick color carries outcome; a merge is slightly taller, because that is the point
// of the night, not decoration.
export function svgTickTimeline(entries: CycleEntry[], width = 640, height = 56): string {
  if (entries.length < 2) return "";
  const padL = 8;
  const padR = 8;
  const padT = 8;
  const axisY = height - 16;
  const w = width - padL - padR;
  const t0 = new Date(entries[0].at).getTime();
  const t1 = new Date(entries[entries.length - 1].at).getTime();
  const span = Math.max(t1 - t0, 1);
  const x = (at: string) => padL + ((new Date(at).getTime() - t0) / span) * w;

  const ticks = entries
    .map((e) => {
      const tall = e.outcome === "merged";
      const hgt = tall ? 22 : 14;
      const cls = `tt-${e.outcome}`;
      return `<line x1="${x(e.at).toFixed(1)}" y1="${axisY - hgt}" x2="${x(e.at).toFixed(1)}" y2="${axisY}" stroke-width="${tall ? 2.8 : 1.7}" stroke-linecap="round" class="${cls}"><title>${e.cycleId} — ${e.outcome}</title></line>`;
    })
    .join("\n");
  const fmt = (iso: string) => iso.slice(11, 16) + "z";
  return `<svg viewBox="0 0 ${width} ${height}" class="chart" role="img" aria-label="last shift timeline">
${ticks}
<line x1="${padL}" y1="${axisY}" x2="${(padL + w).toFixed(1)}" y2="${axisY}" stroke="currentColor" stroke-opacity="0.25" stroke-width="1"/>
<text x="${padL}" y="${(height - 3).toFixed(1)}" font-size="9" fill="currentColor" fill-opacity="0.5" ${FONT}>${fmt(entries[0].at)}</text>
<text x="${(padL + w).toFixed(1)}" y="${(height - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="currentColor" fill-opacity="0.5" ${FONT}>${fmt(entries[entries.length - 1].at)}</text>
</svg>`;
}
