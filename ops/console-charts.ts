// Geometry is computed from the ledger. SVG viewports let the plot stretch
// horizontally while type, label gutters, and row heights stay readable.
import type { CycleEntry, NightAggregate } from "./ledger-activity.ts";
import { esc } from "./console-shared.ts";

const LABEL = 'fill="currentColor" fill-opacity="0.88"';
const show = (value: number) => Number(value.toFixed(4));
const percent = (fraction: number) => `${show(fraction * 100)}%`;

// The plot is fluid and its margins reserve room for fixed-size labels.
function chart(width: number, height: number, label: string, summary: string, left: number, right: number, body: string): string {
  return `<svg width="${width}" height="${height}" class="chart" role="img" aria-label="${esc(label)}"
  style="width:calc(100% - ${left + right}px);height:${height}px;margin-inline:${left}px ${right}px;overflow:visible;font:11px var(--mono, monospace);font-variant-numeric:tabular-nums">
  <title>${esc(label)}</title>
  <desc>${esc(summary)}</desc>
${body}
</svg>`;
}

function timeScale(times: number[]) {
  const start = times[0];
  const span = times[times.length - 1] - start;
  return (time: number) => span > 0 ? (time - start) / span : 0.5;
}

export interface BurndownPoint {
  at: string;
  count: number;
}

// This ledger scan measured the expanded Sonar scope.
const SCOPE_CHANGE_AT = Date.parse("2026-12-18T17:03:55.542Z");

export function svgBurndown(series: BurndownPoint[], width = 640, height = 172): string {
  if (series.length < 2) return "";
  const first = series[0];
  const last = series[series.length - 1];
  const times = series.map((point) => Date.parse(point.at));
  const position = timeScale(times);
  const max = Math.max(1, ...series.map((point) => point.count));
  const yTicks = [...new Set([0, Math.round(max / 2), max])];
  const left = 13 + String(max).length * 7;
  const right = 16 + String(last.count).length * 8;

  let jump = 0;
  let increase = 0;
  for (let i = 1; i < series.length; i++) {
    const delta = series[i].count - series[i - 1].count;
    if (delta > increase) {
      increase = delta;
      jump = i;
    }
  }
  const top = increase >= 5 ? 42 : 14;
  height = Math.max(height, top + 64);
  const bottom = height - 28;
  const y = (value: number) => show(bottom - (value / max) * (bottom - top));
  const x = (time: number) => show(position(time) * width);
  const firstX = x(times[0]);
  const lastX = x(times[times.length - 1]);
  const lastPosition = percent(position(times[times.length - 1]));
  const lastY = y(last.count);
  let step = `M ${firstX} ${y(first.count)}`;
  for (let i = 1; i < series.length; i++) {
    step += ` H ${x(times[i])} V ${y(series[i].count)}`;
  }
  const area = lastX > firstX
    ? `<path d="${step} L ${lastX} ${bottom} H ${firstX} Z" fill="url(#bd-fade)"/>`
    : "";
  const grid = yTicks.map((value) => `
  <line x2="100%" y1="${y(value)}" y2="${y(value)}" stroke="currentColor" stroke-opacity="${value === 0 ? 0.32 : 0.18}"/>
  <text x="-9" y="${y(value)}" dy=".35em" text-anchor="end" ${LABEL}>${value}</text>`).join("");
  const jumpPosition = position(times[jump]);
  const noteX = percent(jumpPosition);
  const noteAnchor = jumpPosition > 0.5 ? "end" : "start";
  const noteText = times[jump] === SCOPE_CHANGE_AT ? "scope widens" : `+${increase} issues`;
  const note = increase >= 5
    ? `<text x="${noteX}" y="13" text-anchor="${noteAnchor}" ${LABEL}>${noteText}</text>
  <line x1="${noteX}" y1="21" x2="${noteX}" y2="${top - 5}" stroke="currentColor" stroke-opacity="0.55" stroke-dasharray="2 3"/>`
    : "";
  const date = (time: number) => new Date(time).toISOString().slice(5, 10);
  const labels = firstX === lastX
    ? `<text x="${lastPosition}" y="${height - 7}" text-anchor="middle" ${LABEL}>${date(times[0])}</text>`
    : `<text y="${height - 7}" ${LABEL}>${date(times[0])}</text>
  <text x="100%" y="${height - 7}" text-anchor="end" ${LABEL}>${date(times[times.length - 1])}</text>`;

  const summary = `${series.length} measuring scans; open issues moved from ${first.count} on ${first.at.slice(0, 10)} to ${last.count} on ${last.at.slice(0, 10)}.`;
  return chart(width, height, "open issues over time", summary, left, right, `
  <defs>
    <linearGradient id="bd-fade" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${top}" y2="${bottom}">
      <stop offset="0%" stop-color="currentColor" stop-opacity="0.20" class="burndown-area"/>
      <stop offset="100%" stop-color="currentColor" stop-opacity="0.015" class="burndown-area"/>
    </linearGradient>
  </defs>
  ${grid}
  <svg width="100%" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" style="overflow:visible">
    ${area}
    <path d="${step}" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" class="burndown-line" fill="none"/>
  </svg>
  ${note}
  <circle cx="${lastPosition}" cy="${lastY}" r="5.5" fill="var(--surface)" stroke="currentColor" stroke-opacity="0.58" class="burndown-area"/>
  <circle cx="${lastPosition}" cy="${lastY}" r="3" class="burndown-dot"/>
  <text x="${lastPosition}" dx="11" y="${lastY}" dy=".35em" font-size="13" font-weight="650" class="burndown-num">${last.count}</text>
  ${labels}`);
}

// Continuous stacks share one scale. The full-length track makes the unused
// portion of that common scale visible without adding any outcome data.
export function svgOutcomeBars(nights: NightAggregate[], width = 640): string {
  if (!nights.length) return "";
  const rowHeight = 31;
  const barHeight = 13;
  const height = nights.length * rowHeight + 4;
  const maxTotal = Math.max(1, ...nights.map((night) => night.cycles));
  const counts = nights.map((night) => `${night.merged}m  ${night.refused}r`);
  const right = 14 + Math.max(...counts.map((count) => count.length)) * 7;
  const rows = nights.map((night, i) => {
    const center = 2 + (i + 0.5) * rowHeight;
    const top = center - barHeight / 2;
    const outcomes = [
      [night.merged, "ob-merged"],
      [night.refused, "ob-refused"],
      [night.quotaSkipped, "ob-quota"],
      [night.cliFailed, "ob-failed"],
      [night.delegatedOpen + night.idle, "ob-idle"],
    ] as const;
    let offset = 0;
    const segments = outcomes.filter(([count]) => count > 0).map(([count, cls]) => {
      const start = percent(offset / maxTotal);
      offset += count;
      return `<rect x="${start}" y="${top}" width="${percent(count / maxTotal)}" height="${barHeight}" rx="2" class="${cls}"/>`;
    }).join("");
    return `<text x="-48" y="${center}" dy=".35em" ${LABEL}>${esc(night.date.slice(5))}</text>
  <rect y="${top}" width="100%" height="${barHeight}" rx="4" fill="var(--surface-3)" opacity="0.55"/>
  ${segments}
  <text x="100%" dx="${right - 2}" y="${center}" dy=".35em" text-anchor="end" xml:space="preserve" ${LABEL}>${counts[i]}</text>`;
  }).join("\n");

  const summary = nights.map((night) => `${night.date}: ${night.cycles} cycles, ${night.merged} merged, ${night.refused} refused, ${night.quotaSkipped} quota-skipped`).join("; ") + ".";
  return chart(width, height, "outcomes per night", summary, 50, right, rows);
}

// Use elapsed time for spacing. All ticks land on the same baseline, and merges
// are painted last to keep them visible in dense groups.
export function svgTickTimeline(entries: CycleEntry[], width = 640, height = 72): string {
  if (!entries.length) return "";
  height = Math.max(height, 62);
  const times = entries.map((entry) => Date.parse(entry.at));
  const position = timeScale(times);
  const axisY = height - 27;
  const first = times[0];
  const last = times[times.length - 1];
  const tick = (entry: CycleEntry, time: number) => {
    const merge = entry.outcome === "merged";
    const x = percent(position(time));
    const top = axisY - (merge ? 29 : 12);
    const outcome = esc(entry.outcome);
    return `<line x1="${x}" y1="${top}" x2="${x}" y2="${axisY}" stroke="currentColor" stroke-width="${merge ? 3 : 1.5}" stroke-linecap="round" class="tt-${outcome}"><title>${esc(entry.cycleId)} — ${outcome} · ${esc(entry.at)}</title></line>`;
  };
  const regular: string[] = [];
  const merges: string[] = [];
  entries.forEach((entry, i) => {
    (entry.outcome === "merged" ? merges : regular).push(tick(entry, times[i]));
  });
  const label = (time: number, anchor: string) => {
    const x = percent(position(time));
    const utc = new Date(time).toISOString().slice(11, 16);
    return `<line x1="${x}" x2="${x}" y1="${axisY + 4}" y2="${axisY + 7}" stroke="currentColor" stroke-opacity="0.38"/>
  <text x="${x}" y="${height - 3}" text-anchor="${anchor}" ${LABEL}>${utc}z</text>`;
  };
  const labels = first === last
    ? label(first, "middle")
    : label(first, "start") + (last - first >= 120_000 ? label((first + last) / 2, "middle") : "") + label(last, "end");

  const mergeCount = entries.filter((entry) => entry.outcome === "merged").length;
  const summary = `${entries.length} cycle${entries.length === 1 ? "" : "s"} from ${entries[0].at} to ${entries[entries.length - 1].at}; ${mergeCount} merged.`;
  return chart(width, height, "last shift timeline", summary, 3, 3, `
  <line x1="${percent(position(first))}" x2="${percent(position(last))}" y1="${axisY}" y2="${axisY}" stroke="currentColor" stroke-opacity="0.30"/>
  ${regular.join("\n")}
  ${merges.join("\n")}
  ${labels}`);
}

// svgSparkline — a tiny inline trend line for the figure cards: one polyline through
// the per-night values, oldest left to newest right, with a soft area under it and a
// dot on the latest value. No axes, no labels — the numeral above it is the reading.
export function svgSparkline(values: number[], stroke: string, width = 180, height = 40): string {
  if (values.length < 2) return "";
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const pad = 3;
  const x = (i: number) => show(pad + (i / (values.length - 1)) * (width - pad * 2));
  const y = (v: number) => show(height - pad - ((v - min) / span) * (height - pad * 2));
  const points = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const lastX = x(values.length - 1);
  const lastY = y(values[values.length - 1]);
  const firstX = x(0);
  const baseline = height - pad;
  const area = `M ${firstX} ${y(values[0])} ` + values.slice(1).map((v, i) => `L ${x(i + 1)} ${y(v)}`).join(" ")
    + ` L ${lastX} ${baseline} L ${firstX} ${baseline} Z`;
  return `<svg width="${width}" height="${height}" class="sparkline" role="img" aria-label="trend across ${values.length} nights, latest ${values[values.length - 1]}"
  style="width:100%;height:${height}px;overflow:visible" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
  <path d="${area}" fill="${stroke}" fill-opacity="0.12"/>
  <polyline points="${points}" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="${lastX}" cy="${lastY}" r="2.4" fill="${stroke}"/>
</svg>`;
}
