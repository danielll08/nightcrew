// console-shell.ts — the frame of the operator console: design tokens, sidebar shell,
// the night sky, view switching. Owns the visual system; sections own their content.
import type { DirectionFile } from "./operator-direction.ts";
import type { CycleEntry, ShiftStatus, NightAggregation } from "./ledger-activity.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, relTime } from "./console-shared.ts";
import { renderStatsSection, STATS_CSS } from "./console-stats.ts";
import { renderChatSection, CHAT_CSS } from "./console-chat.ts";
import { readFileSync } from "node:fs";

// Fonts are vendored beside this module in ops/fonts. They are read lazily on the first
// render, embedded as data URIs so the console stays one self-contained HTML document,
// and cached in module state. If an asset is missing the system stacks render silently.
const FONT_FACES = [
  { family: "Space Grotesk", file: "./fonts/SpaceGrotesk-var.woff2", weight: "300 700" },
  { family: "JetBrains Mono", file: "./fonts/JetBrainsMono-var.woff2", weight: "100 800" },
] as const;

let fontFaceCssCache: string | undefined;

function fontFaceCss(): string {
  if (fontFaceCssCache !== undefined) return fontFaceCssCache;
  const faces: string[] = [];
  for (const { family, file, weight } of FONT_FACES) {
    try {
      const base64 = readFileSync(new URL(file, import.meta.url)).toString("base64");
      faces.push(`@font-face { font-family: "${family}"; src: url("data:font/woff2;base64,${base64}") format("woff2"); font-weight: ${weight}; font-style: normal; font-display: swap; }`);
    } catch {
      // missing font asset — the system fallback stack still carries the page
    }
  }
  fontFaceCssCache = faces.join("\n");
  return fontFaceCssCache;
}

const PAGE_CSS = `
:root {
  /* the night watch: tinted night blues, one luminous ledger green, calm data in the dark */
  --bg: #090c11;
  --surface: #0e141b;
  --surface-2: #141c25;
  --surface-3: #1b2531;
  --text: #e7eae8;
  --muted: #a5b1a9;
  --dim: #8a958e;
  --accent: #5fd393;
  --accent-soft: rgba(95,211,147,0.09);
  --accent-line: rgba(95,211,147,0.34);
  --amber: #d9b374; --amber-soft: rgba(217,179,116,0.09);
  --red: #dd8f8a; --red-soft: rgba(221,143,138,0.10);
  --blue: #8fafcf; --blue-soft: rgba(143,175,207,0.09);
  --line: rgb(214 229 240 / 8%);
  --line-strong: rgb(214 229 240 / 13%);
  --mono: "JetBrains Mono", ui-monospace, "Cascadia Mono", SFMono-Regular, Menlo, Consolas, monospace;
  --sans: "Space Grotesk", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --motion: 180ms ease-out;
  --card-shadow: none;
}
* { box-sizing:border-box; }
html { background:var(--bg); color-scheme:dark; }
::selection { background:var(--accent); color:var(--bg); }
::-webkit-scrollbar { width:10px; height:10px; }
::-webkit-scrollbar-thumb { background:var(--surface-3); border-radius:6px; border:2px solid var(--bg); }
::-webkit-scrollbar-track { background:transparent; }
body { margin:0; color:var(--text); background:var(--bg);
  font:14px/1.58 var(--sans); font-variant-numeric:tabular-nums; -webkit-font-smoothing:antialiased; }
/* the night itself: a sparse starfield canopy over the console, fading into the dark.
   stars are fixed decoration — content scrolls beneath an unmoving sky. */
body::before {
  content:""; position:fixed; inset:0 0 auto; height:44vh; z-index:0; pointer-events:none;
  background-image:
    radial-gradient(1.5px 1.5px at 8% 18%, rgb(230 240 235 / 50%), transparent 100%),
    radial-gradient(1px 1px at 15% 42%, rgb(230 240 235 / 32%), transparent 100%),
    radial-gradient(1px 1px at 22% 12%, rgb(143 175 207 / 45%), transparent 100%),
    radial-gradient(1.5px 1.5px at 31% 30%, rgb(230 240 235 / 40%), transparent 100%),
    radial-gradient(1px 1px at 38% 8%, rgb(230 240 235 / 30%), transparent 100%),
    radial-gradient(1px 1px at 45% 36%, rgb(95 211 147 / 45%), transparent 100%),
    radial-gradient(1.5px 1.5px at 52% 16%, rgb(230 240 235 / 48%), transparent 100%),
    radial-gradient(1px 1px at 58% 44%, rgb(230 240 235 / 26%), transparent 100%),
    radial-gradient(1px 1px at 64% 10%, rgb(143 175 207 / 40%), transparent 100%),
    radial-gradient(1.5px 1.5px at 71% 26%, rgb(230 240 235 / 42%), transparent 100%),
    radial-gradient(1px 1px at 78% 48%, rgb(230 240 235 / 24%), transparent 100%),
    radial-gradient(1px 1px at 84% 14%, rgb(95 211 147 / 38%), transparent 100%),
    radial-gradient(1.5px 1.5px at 90% 32%, rgb(230 240 235 / 45%), transparent 100%),
    radial-gradient(1px 1px at 95% 8%, rgb(230 240 235 / 30%), transparent 100%),
    radial-gradient(1px 1px at 4% 55%, rgb(230 240 235 / 22%), transparent 100%),
    radial-gradient(1px 1px at 26% 58%, rgb(230 240 235 / 20%), transparent 100%),
    radial-gradient(1px 1px at 49% 60%, rgb(230 240 235 / 22%), transparent 100%),
    radial-gradient(1px 1px at 68% 56%, rgb(230 240 235 / 18%), transparent 100%),
    radial-gradient(1px 1px at 88% 62%, rgb(230 240 235 / 20%), transparent 100%);
  -webkit-mask-image:linear-gradient(to bottom, black 30%, transparent 96%);
  mask-image:linear-gradient(to bottom, black 30%, transparent 96%);
}
.app { position:relative; z-index:1; }
.app { display:flex; min-height:100vh; }

/* ---------- sidebar ---------- */
.sidebar { width:218px; flex:none; padding:28px 12px 20px; display:flex; flex-direction:column; gap:4px;
  position:sticky; top:0; height:100vh; background:#080c11; border-right:1px solid var(--line); }
.brand { padding:0 10px 20px; display:flex; align-items:center; gap:11px;
  margin-bottom:12px; border-bottom:1px solid var(--line); }
.brand svg { flex:none; width:30px; height:30px; padding:6px;
  border-radius:6px; background:var(--accent-soft); border:1px solid var(--accent-line); }
.brand b { font-size:16px; font-weight:650; letter-spacing:-0.025em; display:block; line-height:1.2; font-family:var(--sans); }
.brand span { font-size:11px; color:var(--muted); display:block; margin-top:2px; letter-spacing:0.01em; }
.nav-item { position:relative; display:flex; align-items:center; gap:9px; padding:9px 11px; min-height:40px;
  border-radius:6px; color:var(--muted); text-decoration:none; font-size:13.5px; font-weight:550;
  transition:background-color var(--motion), color var(--motion); }
.nav-item:hover { background:var(--surface-2); color:var(--text); }
.nav-item.active { background:var(--surface-2); color:var(--text); box-shadow:inset 0 0 0 1px var(--line-strong); }
.nav-item.active::before { content:""; position:absolute; left:0; top:11px; bottom:11px; width:2px;
  border-radius:2px; background:var(--accent); }
:where(a, button, summary, textarea):focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.nav-item .count { margin-left:auto; min-width:22px; padding:1px 6px; border-radius:4px;
  font:10.5px/1.5 var(--mono); color:var(--muted); background:rgb(230 240 235 / 6%); text-align:center; }
.nav-item .count:empty { display:none; }
.nav-item .count.attn { color:var(--amber); background:var(--amber-soft); }
.sidebar-foot { margin-top:auto; padding:14px 10px 0; border-top:1px solid var(--line);
  font:10.5px/1.6 var(--mono); color:var(--dim); }

/* ---------- night pulse: the sidebar as the shift's instrument panel ---------- */
.pulse { margin:22px 4px 0; padding:14px 12px 13px;
  background:var(--surface); border:1px solid var(--line); border-radius:10px;
  box-shadow:0 1px 2px rgb(0 0 0 / 22%), inset 0 1px 0 rgb(230 240 235 / 3%); }
.pulse-label { font:600 9.5px/1 var(--mono); letter-spacing:0.14em; text-transform:uppercase;
  color:var(--dim); margin-bottom:10px; display:flex; align-items:center; gap:6px; }
.pulse-label .dot { width:4px; height:4px; border-radius:50%; background:var(--accent); flex:none; }
.pulse-label .dot.live { animation:pulse 2.2s ease-in-out infinite; }
.pulse-cycle { font:11px/1.4 var(--mono); color:var(--muted); margin-bottom:10px; }
.pulse-cycle b { color:var(--text); font-weight:600; font-size:12px; }
.pulse-cycle .pulse-ago { color:var(--dim); display:block; margin-top:1px; font-size:10px; }
.pulse-strip { display:flex; align-items:flex-end; gap:3px; height:20px; margin-bottom:11px; }
.pulse-strip .tick { flex:none; width:3px; border-radius:1.5px; height:100%; opacity:0.85;
  transition:transform 120ms ease-out, opacity 120ms ease-out; transform-origin:bottom; }
.pulse-strip .tick:hover { transform:scaleY(1.15); opacity:1; }
.tick.t-merged { background:var(--accent); }
.tick.t-refused { background:var(--red); opacity:0.5; }
.tick.t-quota-skipped { background:var(--amber); opacity:0.45; }
.tick.t-cli-failed { background:var(--red); opacity:0.8; }
.tick.t-delegated-open { background:var(--blue); opacity:0.75; }
.tick.t-idle-or-wait { background:var(--muted); opacity:0.2; }
.pulse-figs { display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px;
  border-top:1px solid var(--line); padding-top:9px; }
.pulse-figs div { display:flex; flex-direction:column; gap:1px; }
.pulse-figs b { font:600 13px/1.2 var(--mono); color:var(--text); font-variant-numeric:tabular-nums; }
.pulse-figs span { font:9px/1.2 var(--mono); letter-spacing:0.04em; color:var(--dim); text-transform:uppercase; }
@media (max-width:720px) { .pulse { display:none; } }

/* ---------- main ---------- */
.main { flex:1; min-width:0; padding:0 34px 72px; }
.content { max-width:880px; margin:0 auto; }
.topbar { position:relative; isolation:isolate; display:flex; align-items:center; gap:16px; min-height:64px;
  padding:18px 0 16px; border-bottom:1px solid var(--line-strong); margin-bottom:6px; }
.topbar h1 { font:600 clamp(17px, 1.9vw, 19px)/1.25 var(--sans); letter-spacing:-0.02em;
  margin:0; text-wrap:balance; color:var(--text); }
.topbar h1::before { content:"// "; color:var(--dim); font-weight:400; font-family:var(--mono); font-size:0.82em; letter-spacing:0; }
.topbar .spacer { flex:1; }
.skyline { position:absolute; inset:0 -24px; width:calc(100% + 48px); height:100%;
  z-index:-1; pointer-events:none; background:
    radial-gradient(ellipse 55% 95% at 50% 0%, rgb(95 211 147 / 10%), transparent 70%),
    radial-gradient(ellipse 40% 80% at 85% 0%, rgb(143 175 207 / 5%), transparent 65%); }

/* Animate only a change between views. */
section[id^="view-"].view-entering { animation:viewin 200ms ease-out; }
@keyframes viewin { from { opacity:0.65; transform:translateY(4px); } to { opacity:1; transform:none; } }

/* ---------- shift status ---------- */
.pill { display:inline-flex; flex:none; align-items:center; gap:8px; padding:6px 13px; border-radius:999px;
  font:600 11px/1.4 var(--mono); letter-spacing:0.03em; background:var(--surface-2); color:var(--muted);
  border:1px solid var(--line); }
.pill .dot { width:5px; height:5px; border-radius:50%; background:currentColor; flex:none; }
.pill.running .dot { animation:pulse 2.2s ease-in-out infinite; }
@keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.35; } }
.pill.running { color:var(--accent); background:var(--accent-soft); border-color:var(--accent-line); }
.pill.completed { color:var(--blue); background:var(--blue-soft); }
.pill .detail { padding-left:7px; border-left:1px solid var(--line-strong);
  color:var(--muted); font-size:10px; font-weight:450; }

/* ---------- cards & figures ---------- */
.card { background:var(--surface); border:1px solid var(--line); border-radius:14px; padding:20px 22px; margin:0 0 14px;
  box-shadow:0 1px 2px rgb(0 0 0 / 22%), inset 0 1px 0 rgb(230 240 235 / 3%); }
.card h2 { font-family:var(--sans); font-size:16px; line-height:1.3; font-weight:600; margin:0 0 5px; letter-spacing:-0.015em; }
.card .sub { color:var(--muted); font-size:12.5px; margin-bottom:14px; line-height:1.6; max-width:75ch; }
.card .sub b { font-weight:650; }
.card .sub code { font-family:var(--mono); font-size:11px; color:var(--dim); }

.chart { width:100%; height:auto; display:block; color:var(--muted); }
.burndown-line { stroke:var(--accent); opacity:0.9; }
.burndown-area { color:var(--accent); }
.burndown-dot { fill:var(--accent); }
.burndown-num { fill:var(--accent); }
.ob-merged { fill:var(--accent); }
.ob-refused { fill:var(--red); opacity:0.55; }
.ob-quota { fill:var(--amber); opacity:0.45; }
.ob-failed { fill:var(--red); opacity:0.8; }
.ob-idle { fill:var(--muted); opacity:0.22; }
.ob-merged, .ob-refused, .ob-quota, .ob-failed, .ob-idle { rx:2; }
.tt-merged { stroke:var(--accent); }
.tt-refused { stroke:var(--red); opacity:0.7; }
.tt-quota-skipped { stroke:var(--amber); opacity:0.55; }
.tt-cli-failed { stroke:var(--red); }
.tt-delegated-open { stroke:var(--blue); opacity:0.8; }
.tt-idle-or-wait { stroke:var(--muted); opacity:0.4; }
.composer textarea, .replybox textarea { width:100%; min-height:66px; padding:11px 13px; color:var(--text);
  background:var(--bg); border:1px solid var(--line-strong); border-radius:6px; resize:vertical;
  font:13.5px/1.55 var(--sans); transition:border-color var(--motion); }
.composer textarea:hover, .replybox textarea:hover { border-color:var(--dim); }
.composer textarea:focus, .replybox textarea:focus { border-color:var(--accent); }
textarea::placeholder { color:var(--dim); }
button { margin-top:10px; padding:9px 16px; min-height:40px; background:var(--accent); color:#08110c;
  border:none; border-radius:6px; font-family:var(--sans); font-weight:650; font-size:13px;
  cursor:pointer; transition:background-color var(--motion); }
button:hover:enabled { background:#79dda4; }
button:active:enabled { background:#4fc284; }
button:disabled { opacity:0.55; cursor:default; }
.status-flash { color:var(--accent); font-size:12px; margin-top:8px; min-height:15px; }
details summary { cursor:pointer; color:var(--muted); font-size:13px; padding:7px 0; user-select:none;
  transition:color var(--motion); border-radius:6px; }
details summary:hover { color:var(--text); }
details[open] summary { margin-bottom:2px; }

.empty { color:var(--muted); text-align:center; padding:30px 16px; font-size:13.5px; line-height:1.75; }
.empty code { font-family:var(--mono); font-size:12px; color:var(--dim); }
footer { color:var(--dim); font-size:11px; text-align:center; margin-top:34px; font-family:var(--mono); }
[hidden] { display:none !important; }

/* Section styles follow the shell, so scope shared type overrides to the card. */
.card .fig b { font-size:clamp(30px, 3.2vw, 42px); font-weight:300; letter-spacing:-0.02em; font-family:var(--mono); }
.card .fig span { font-size:13px; }
.card .fig .delta { font-size:11px; margin-left:0; }


/* ============================================================
   THE WATCH FLOOR — tape + hero display + typographic drama
   ============================================================ */

/* the tape: continuous cycle strip dưới topbar — control-room ticker */
.tape { display:flex; align-items:center; gap:10px; margin:10px 0 20px;
  padding:8px 12px; background:var(--surface); border:1px solid var(--line); border-radius:8px;
  box-shadow:0 1px 2px rgb(0 0 0 / 22%), inset 0 1px 0 rgb(230 240 235 / 3%); }
.tape-endcap, .tape-now { font:600 9px/1 var(--mono); letter-spacing:0.12em; text-transform:uppercase;
  color:var(--dim); flex:none; }
.tape-now { color:color-mix(in srgb, var(--accent) 70%, var(--muted)); }
.tape-strip { flex:1; display:flex; gap:2px; height:18px; align-items:stretch; overflow:hidden; }
.tape-seg { flex:1 1 0; min-width:2px; border-radius:1px; opacity:0.85;
  transition:opacity 120ms ease-out, transform 120ms ease-out; }
.tape-seg:hover { opacity:1; transform:scaleY(1.2); }
.tape-seg.ts-merged { background:var(--accent); }
.tape-seg.ts-refused { background:var(--red); opacity:0.5; }
.tape-seg.ts-quota-skipped { background:var(--amber); opacity:0.45; }
.tape-seg.ts-cli-failed { background:var(--red); opacity:0.8; }
.tape-seg.ts-delegated-open { background:var(--blue); opacity:0.75; }
.tape-seg.ts-idle-or-wait { background:var(--muted); opacity:0.18; }

/* hero display: the cycle numeral as a wall-sized instrument reading */
.shift-hero { position:relative; overflow:hidden; }
.shift-hero .hero-lead { font-size:15px; color:var(--muted); max-width:52ch; }
.hero-display { display:flex; align-items:flex-end; gap:14px; margin:6px 0 4px; }
.hero-num { font:300 clamp(72px, 9vw, 110px)/0.95 var(--mono); letter-spacing:-0.04em;
  color:var(--accent); font-variant-numeric:tabular-nums;
  text-shadow:0 0 24px rgb(95 211 147 / 12%); }
.hero-num-label { font:600 10px/1.5 var(--mono); letter-spacing:0.14em; text-transform:uppercase;
  color:var(--dim); padding-bottom:10px; }
.shift-hero .hero-facts { margin-top:10px; }
.shift-hero.running { border-color:color-mix(in srgb, var(--accent) 22%, var(--line)); }

/* figures: instrument numerals — bigger, lighter, tabular */
.card .fig b { font-size:clamp(38px, 4vw, 52px); font-weight:300; letter-spacing:-0.03em; }

/* typographic drama cho section headings trong cards */
.card h2 { font-size:15px; letter-spacing:0.01em; }
.card h2::after { content:""; display:block; width:22px; height:2px; margin-top:7px;
  background:color-mix(in srgb, var(--accent) 45%, transparent); border-radius:1px; }

@media (max-width: 940px) {
  .pill .detail { display:none; }
}
@media (max-width: 720px) {
  .app { flex-direction:column; }
  .sidebar { width:auto; height:auto; position:static; flex-direction:row; flex-wrap:wrap;
    align-items:center; padding:12px 16px; gap:4px; border-right:none; border-bottom:1px solid var(--line); }
  .brand { padding:0; margin:0 auto 0 0; border:0; gap:8px; }
  .brand b { font-size:16px; }
  .sidebar-foot { display:none; }
  .nav-item { padding:9px 10px; gap:6px; }
  .nav-item.active::before { left:10px; right:10px; top:auto; bottom:0; width:auto; height:2px; }
  .main { padding:0 16px 48px; }
  .topbar { min-height:56px; padding:12px 0; }
  .skyline { inset-inline:0; width:100%; }
  .card { padding:16px; border-radius:12px; }
  .card .figures { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:16px; }
  .card .fig b { font-size:42px; }
  .msg { max-width:93%; }
  .act-task { white-space:normal; }
  .act-row { flex-wrap:wrap; }
}
@media (max-width: 480px) {
  .topbar { flex-wrap:wrap; gap:10px; padding:20px 0; }
  .topbar h1 { flex-basis:100%; text-wrap:initial; font-size:14px; }
  .topbar .spacer { display:none; }
  .pill .detail { display:inline; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation:none !important; transition:none !important; }
  section[id^="view-"].view-entering { animation:none; }
  :root { --motion:0s; }
}
`;

// Without a viewBox, percentage positions follow the viewport while radii stay in CSS pixels.
function skyline(): string {
  const stars = [
    [4, 29, 0.7, 0.35], [11, 11, 0.6, 0.46], [19, 79, 0.7, 0.24],
    [25, 18, 1, 0.44], [32, 94, 0.6, 0.30], [39, 26, 0.7, 0.32],
    [45, 9, 0.6, 0.37], [49, 74, 0.9, 0.43], [55, 41, 0.6, 0.38],
    [58, 20, 0.9, 0.52], [64, 83, 0.6, 0.36], [67, 55, 0.7, 0.44],
    [72, 14, 0.7, 0.30], [78, 87, 0.8, 0.40], [82, 22, 0.9, 0.44],
    [88, 72, 0.6, 0.32], [92, 11, 0.6, 0.30], [96, 39, 0.8, 0.40],
  ];
  return `<svg class="skyline" fill="#d5e3f6" aria-hidden="true">${stars.map(([x, y, radius, opacity]) =>
    `<circle cx="${x}%" cy="${y}%" r="${radius}" opacity="${opacity}"/>`).join("")}</svg>`;
}


function statusPill(status: ShiftStatus, generatedAt: Date): string {
  if (status.phase === "running") {
    const mins = status.minutesSinceLastCycle !== undefined ? Math.round(status.minutesSinceLastCycle) : "?";
    return `<span class="pill running"><span class="dot"></span>shift running<span class="detail">cycle ${status.cycleSeq ?? "?"} · last cycle ${mins} min ago</span></span>`;
  }
  if (status.phase === "completed") {
    return `<span class="pill completed"><span class="dot"></span>shift completed<span class="detail">last cycle ${status.lastCycleAt ? relTime(status.lastCycleAt, generatedAt) : "unknown"}</span></span>`;
  }
  return `<span class="pill"><span class="dot"></span>quiet<span class="detail">no active shift</span></span>`;
}


export interface ConsoleModel {
  digest: MorningDigest | null;
  escalations: Escalation[];
  directions: DirectionFile[];
  activity: CycleEntry[];
  status: ShiftStatus | null;
  aggregation: NightAggregation;
  timeline: CycleEntry[];
}

function renderTape(timeline: CycleEntry[]): string {
  // the night's tape: recent cycles as a continuous strip across the console —
  // control rooms read tapes, not tables. newest at the right edge.
  if (!timeline.length) return "";
  const recent = timeline.slice(-48);
  const segs = recent.map((c) => {
    const when = c.at ? c.at.slice(11, 16) : "";
    return `<span class="tape-seg ts-${esc(c.outcome)}" title="${esc(c.cycleId)} · ${esc(c.outcome)}${when ? " · " + esc(when) : ""}"></span>`;
  }).join("");
  return `<div class="tape" aria-label="recent cycles tape"><span class="tape-endcap">cycle tape</span><div class="tape-strip">${segs}</div><span class="tape-now">now ▸</span></div>`;
}

function renderPulse(status: ShiftStatus | null, aggregation: NightAggregation, timeline: CycleEntry[]): string {
  const t = aggregation.totals;
  const recent = timeline.slice(-30);
  const ticks = recent.map((c) =>
    `<span class="tick t-${esc(c.outcome)}" title="${esc(c.cycleId)} — ${esc(c.outcome)}"></span>`).join("");
  const live = status?.phase === "running";
  const cycleLine = live
    ? `cycle <b>${status.cycleSeq ?? "?"}</b><span class="pulse-ago">last cycle ${status.minutesSinceLastCycle !== undefined ? Math.round(status.minutesSinceLastCycle) + " min ago" : "unknown"}</span>`
    : status?.phase === "completed"
      ? `<b>shift completed</b><span class="pulse-ago">the crew is off until tonight</span>`
      : `<b>quiet</b><span class="pulse-ago">no active shift</span>`;
  return `<div class="pulse" aria-label="tonight at a glance">
  <div class="pulse-label"><span class="dot${live ? " live" : ""}"></span>tonight</div>
  <div class="pulse-cycle">${cycleLine}</div>
  ${ticks ? `<div class="pulse-strip" title="recent cycles — green merged, red refused, amber quota, dim idle">${ticks}</div>` : ""}
  <div class="pulse-figs">
    <div><b>${t.cycles}</b><span>cycles</span></div>
    <div><b>${t.merged}</b><span>merges</span></div>
    <div><b>${t.refused}</b><span>refusals</span></div>
  </div>
</div>`;
}

export function renderPage(model: ConsoleModel, generatedAt: Date): string {
  const { digest, escalations, directions, activity, status, aggregation, timeline } = model;
  const awaiting = escalations.filter((e) => !e.answered).length;
  const directionCount = directions.reduce((s, f) => s + f.entries.length, 0);

  const statsSection = renderStatsSection(aggregation, timeline, digest, activity, generatedAt, status, awaiting);
  const chatSection = renderChatSection(directions, escalations, digest);

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>nightcrew — operator console</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23090c0e'/%3E%3Cpath d='M21 6a10 10 0 1 0 5 18.7A12 12 0 0 1 21 6z' fill='%235fd393'/%3E%3C/svg%3E">
<style>${fontFaceCss()}${PAGE_CSS}${STATS_CSS}${CHAT_CSS}</style></head><body>
<div class="app">
<nav class="sidebar" aria-label="Console">
  <div class="brand"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.2 14.2A8.5 8.5 0 0 1 9.8 3.8a8.5 8.5 0 1 0 10.4 10.4Z" fill="var(--accent)" fill-opacity="0.9"/></svg><div><b>nightcrew</b><span>operator console</span></div></div>
  <a class="nav-item" data-view="stats" href="#/stats">Overview<span class="count">${aggregation.totals.nights || ""}</span></a>
  <a class="nav-item" data-view="chat" href="#/chat">Chat${awaiting ? `<span class="count attn">${awaiting}</span>` : directionCount ? `<span class="count">${directionCount}</span>` : ""}</a>
  ${renderPulse(status, aggregation, timeline)}
  <div class="sidebar-foot">Source of truth<br><code>runs/</code> ledger</div>
</nav>
<div class="main"><div class="content">
  <div class="topbar">
    ${skyline()}
    <h1>the human half of the loop</h1>
    <div class="spacer"></div>
    ${status ? statusPill(status, generatedAt) : ""}
  </div>
  ${renderTape(timeline)}
  <section id="view-stats">${statsSection}</section>
  <section id="view-chat" hidden>${chatSection}</section>
  <footer>generated ${generatedAt.toISOString()} · grep the ledger and this page agrees</footer>
</div></div>
</div>
<script>
function syncView(animate) {
  const view = location.hash === '#/chat' ? 'chat' : 'stats';
  document.querySelectorAll('.nav-item').forEach(link => {
    const active = link.dataset.view === view;
    const panel = document.getElementById('view-' + link.dataset.view);
    panel.classList.toggle('view-entering', active && animate && panel.hidden);
    panel.hidden = !active;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}
window.addEventListener('hashchange', () => syncView(true));
syncView(false);
async function postForm(form, url, payload, okText) {
  const btn = form.querySelector('button[type=\"submit\"]') || form.querySelector('.send');
  const status = form.querySelector('.status-flash');
  btn.disabled = true;
  try {
    const res = await fetch(url, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload) });
    const data = await res.json();
    if (res.ok && data.ok) {
      status.textContent = okText;
      setTimeout(() => location.reload(), 900);
    } else {
      status.textContent = 'refused: ' + (data.error || res.status);
      btn.disabled = false;
    }
  } catch (e) {
    status.textContent = 'network error — nothing written';
    btn.disabled = false;
  }
  return false;
}
function sendChat(form) {
  if (form.escalation.value) {
    return postForm(form, '/answer', { escalation: form.escalation.value, answer: form.message.value }, 'answer committed to the ledger — reloading');
  }
  return postForm(form, '/direction', { direction: form.message.value }, 'direction committed — the crew reads it tonight');
}
function syncTargets() {
  var form = document.getElementById('chat-composer');
  document.querySelectorAll('.ctarget').forEach(function(p) {
    var active = (p.dataset.escalation || '') === form.escalation.value && (!p.dataset.escalation || form.escalation.value);
    if (!p.dataset.escalation) active = !form.escalation.value;
    p.classList.toggle('on', active);
  });
}
function replyTo(btn) {
  var form = document.getElementById('chat-composer');
  form.escalation.value = btn.dataset.escalation;
  document.getElementById('reply-chip-text').textContent = 'answering: ' + btn.dataset.preview;
  document.getElementById('reply-chip').hidden = false;
  document.getElementById('composer-mode').textContent = 'answering an escalation — verbatim into runs/human-response';
  form.message.placeholder = 'your answer, in your own words';
  syncTargets();
  form.message.focus();
}
function cancelReply() {
  var form = document.getElementById('chat-composer');
  form.escalation.value = '';
  document.getElementById('reply-chip').hidden = true;
  document.getElementById('composer-mode').textContent = 'steering the crew — committed to runs/operator-direction';
  form.message.placeholder = 'a direction for the crew tonight — your own words, into the public ledger';
  syncTargets();
}
function focusEsc(id, btn) {
  var el = document.getElementById(id);
  if (!el) return;
  document.querySelectorAll('.triage-item.focused').forEach(function(b) { b.classList.remove('focused'); });
  if (btn) btn.classList.add('focused');
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('focus-flash');
  setTimeout(function() { el.classList.remove('focus-flash'); }, 1800);
}
function filterChat(btn, mode) {
  var frame = btn.closest('.chatframe');
  frame.dataset.filter = mode === 'all' ? '' : mode;
  frame.querySelectorAll('.cfilter').forEach(function(b) { b.classList.remove('on'); });
  btn.classList.add('on');
}
</script>
</body></html>`;
}

