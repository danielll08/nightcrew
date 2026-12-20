// console-shell.ts — the frame of the operator console: design tokens, sidebar shell,
// the night sky, view switching. Owns the visual system; sections own their content.
import type { DirectionFile } from "./operator-direction.ts";
import type { CycleEntry, ShiftStatus, NightAggregation } from "./ledger-activity.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, relTime } from "./console-shared.ts";
import { renderStatsSection } from "./console-stats.ts";
import { renderChatSection } from "./console-chat.ts";

const PAGE_CSS = `
:root {
  --bg: #0e1118; --surface: #151a24; --surface-2: #1b2130; --surface-3: #232b3d;
  --text: #e9e7e2; --muted: #98a1b3; --dim: #5c6579;
  --accent: #7ed491; --accent-soft: rgba(126,212,145,0.12); --accent-line: rgba(126,212,145,0.35);
  --amber: #d4a960; --amber-soft: rgba(212,169,96,0.12);
  --red: #d4807a; --red-soft: rgba(212,128,122,0.12);
  --blue: #7fa3cc; --blue-soft: rgba(127,163,204,0.13);
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
* { box-sizing: border-box; }
html { background: var(--bg); color-scheme: dark; }
::selection { background: rgba(126,212,145,0.26); color: #f4f2ec; }
::-webkit-scrollbar { width:10px; height:10px; }
::-webkit-scrollbar-thumb { background:var(--surface-3); border-radius:6px; border:2px solid var(--bg); }
::-webkit-scrollbar-track { background:transparent; }
body { margin:0; color:var(--text); background:
  radial-gradient(ellipse 90% 42% at 50% -8%, rgba(90,120,180,0.14), transparent 65%),
  radial-gradient(ellipse 55% 30% at 82% -4%, rgba(126,212,145,0.05), transparent 60%),
  var(--bg);
  background-attachment: fixed;
  font-family:var(--sans); line-height:1.58; font-size:15px; -webkit-font-smoothing:antialiased; }
.app { display:flex; min-height:100vh; }

/* ---------- sidebar ---------- */
.sidebar { width:210px; flex:none; padding:26px 14px; display:flex; flex-direction:column; gap:3px;
  position:sticky; top:0; height:100vh;
  background:linear-gradient(180deg, rgba(255,255,255,0.014), transparent 30%);
  border-right:1px solid rgba(255,255,255,0.045); }
.brand { padding:2px 10px 22px; display:flex; align-items:center; gap:9px; }
.brand svg { flex:none; margin-top:1px; }
.brand b { font-size:16px; font-weight:680; letter-spacing:-0.015em; display:block; line-height:1.2; }
.brand span { font-family:var(--mono); font-size:9.5px; color:var(--dim); letter-spacing:0.03em; display:block; margin-top:2px; }
.nav-item { display:flex; align-items:baseline; gap:8px; padding:9px 11px; border-radius:11px;
  color:var(--muted); text-decoration:none; font-size:13.5px; font-weight:540;
  transition:background 160ms ease-out, color 160ms ease-out; }
.nav-item:hover { background:rgba(255,255,255,0.035); color:var(--text); }
.nav-item.active { background:var(--surface-2); color:var(--text);
  box-shadow:inset 0 1px 0 rgba(255,255,255,0.05), 0 2px 8px rgba(0,0,0,0.2); }
.nav-item:focus-visible, button:focus-visible, summary:focus-visible, textarea:focus-visible {
  outline:2px solid var(--accent-line); outline-offset:2px; }
.nav-item .count { margin-left:auto; font-family:var(--mono); font-size:10.5px; color:var(--dim);
  background:rgba(255,255,255,0.04); padding:1.5px 7px; border-radius:8px; min-width:20px; text-align:center;
  font-variant-numeric:tabular-nums; }
.nav-item.active .count { color:var(--muted); }
.nav-item .count.attn { color:var(--amber); background:var(--amber-soft); }
.nav-label { font-size:10px; letter-spacing:0.1em; text-transform:uppercase; color:var(--dim);
  padding:14px 11px 6px; }
.sidebar-foot { margin-top:auto; padding:14px 11px 4px; font-family:var(--mono); font-size:9.5px;
  color:var(--dim); line-height:1.75; opacity:0.85; }

/* ---------- main ---------- */
.main { flex:1; min-width:0; padding:26px 34px 80px; }
.content { max-width:900px; margin:0 auto; }
.topbar { position:relative; display:flex; align-items:center; gap:14px; margin-bottom:24px; padding:4px 2px; }
.topbar h1 { font-size:19px; font-weight:680; margin:0; letter-spacing:-0.018em; }
.topbar .spacer { flex:1; }
.skyline { position:absolute; inset:-26px -34px -8px; overflow:hidden; pointer-events:none; z-index:-1; }

/* view transition — user-initiated state change, not page-load choreography */
section[id^="view-"] { animation:viewin 240ms cubic-bezier(0.22, 1, 0.36, 1); }
@keyframes viewin { from { opacity:0; transform:translateY(7px); } to { opacity:1; transform:none; } }
@media (prefers-reduced-motion: reduce) { section[id^="view-"] { animation:none; } }

/* live status pill */
.pill { display:inline-flex; align-items:center; gap:7px; padding:6px 13px; border-radius:99px;
  font-size:12.5px; font-weight:560; background:var(--surface); color:var(--muted);
  box-shadow:inset 0 1px 0 rgba(255,255,255,0.04), 0 2px 10px rgba(0,0,0,0.25); }
.pill .dot { width:7px; height:7px; border-radius:50%; background:var(--dim); flex:none; }
.pill.running { color:var(--accent); background:var(--accent-soft); }
.pill.running .dot { background:var(--accent); box-shadow:0 0 9px rgba(126,212,145,0.8); animation:pulse 2s infinite; }
.pill.completed { color:var(--blue); background:var(--blue-soft); }
.pill.completed .dot { background:var(--blue); }
@keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.35; } }
.pill .detail { font-weight:420; color:inherit; opacity:0.72; font-size:11.5px; }

/* ---------- cards & figures ---------- */
.card { background:linear-gradient(180deg, rgba(255,255,255,0.018), transparent 22%), var(--surface);
  border:1px solid rgba(255,255,255,0.045);
  border-radius:18px; padding:24px 26px; margin:0 0 16px;
  box-shadow:0 1px 2px rgba(0,0,0,0.25), 0 14px 34px rgba(0,0,0,0.28); }
.card h2 { font-size:15px; font-weight:680; margin:0 0 3px; letter-spacing:-0.012em; }
.card .sub { color:var(--muted); font-size:12.5px; margin-bottom:14px; line-height:1.6; max-width:75ch; }
.card .sub b { font-weight:650; }
.card .sub code { font-family:var(--mono); font-size:11px; color:var(--dim); }

.figures { display:flex; gap:10px; padding:8px 0 4px; }
.fig { flex:1; min-width:0; }
.fig b { display:block; font-size:44px; font-weight:260; letter-spacing:-0.03em; line-height:1.05;
  font-variant-numeric:tabular-nums; color:#f2f0ea; }
.fig span { display:block; font-size:11.5px; color:var(--muted); margin-top:7px; }
.fig .delta { font-family:var(--mono); font-size:10px; margin-left:7px; font-weight:600; color:var(--dim); }

.chart { width:100%; height:auto; display:block; color:var(--muted); }
.burndown-line { stroke:var(--accent); opacity:0.9; filter:drop-shadow(0 0 5px rgba(126,212,145,0.25)); }
.burndown-area { color:var(--accent); }
.burndown-dot { fill:var(--accent); }
.burndown-num { fill:var(--accent); }
.ob-merged { fill:var(--accent); }
.ob-refused { fill:var(--red); opacity:0.55; }
.ob-quota { fill:var(--amber); opacity:0.45; }
.ob-failed { fill:var(--red); opacity:0.8; }
.ob-idle { fill:var(--muted); opacity:0.22; }
.ob-merged, .ob-refused, .ob-quota, .ob-failed, .ob-idle { rx:2; }
.tt-merged { stroke:var(--accent); filter:drop-shadow(0 0 4px rgba(126,212,145,0.5)); }
.tt-refused { stroke:var(--red); opacity:0.7; }
.tt-quota-skipped { stroke:var(--amber); opacity:0.55; }
.tt-cli-failed { stroke:var(--red); }
.tt-delegated-open { stroke:var(--blue); opacity:0.8; }
.tt-idle-or-wait { stroke:var(--muted); opacity:0.4; }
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

/* ---------- chat ---------- */
.thread { display:flex; flex-direction:column; gap:11px; margin:4px 0 8px; }
.msg { max-width:82%; padding:12px 16px; border-radius:17px; font-size:13.5px; line-height:1.6;
  box-shadow:0 2px 8px rgba(0,0,0,0.18); }
.msg .who { display:block; font-size:10px; letter-spacing:0.05em; margin-bottom:5px; font-family:var(--mono); }
.msg.crew { align-self:flex-start; background:var(--surface-2); color:var(--text);
  border-bottom-left-radius:5px; border:1px solid rgba(255,255,255,0.04); }
.msg.crew .who { color:var(--amber); }
.msg.you { align-self:flex-end; background:var(--accent-soft); color:var(--text);
  border-bottom-right-radius:5px; border:1px solid rgba(126,212,145,0.14); }
.msg.you .who { color:var(--accent); text-align:right; }
.msg .evidence-line { font-family:var(--mono); font-size:9.5px; color:var(--dim); margin-top:7px; }
.msg p { margin:6px 0; }
.answered-tag { color:var(--accent); }
.open-tag { color:var(--amber); }

.composer textarea, .replybox textarea { width:100%; min-height:66px; padding:12px 14px; color:var(--text);
  background:rgba(0,0,0,0.22); border:1px solid var(--surface-3); border-radius:13px; resize:vertical;
  font-family:var(--sans); font-size:13.5px; line-height:1.55; transition:border-color 160ms, box-shadow 160ms; }
textarea:focus { outline:none; border-color:var(--accent-line); box-shadow:0 0 0 3px rgba(126,212,145,0.08); }
textarea::placeholder { color:var(--dim); }
button { margin-top:10px; padding:10px 22px; background:var(--accent); color:#101f0e;
  border:none; border-radius:12px; font-family:var(--sans); font-weight:680; font-size:13px;
  cursor:pointer; transition:filter 150ms ease-out, transform 110ms ease-out, box-shadow 150ms;
  box-shadow:0 2px 10px rgba(126,212,145,0.18); }
button:hover { filter:brightness(1.1); box-shadow:0 3px 16px rgba(126,212,145,0.3); }
button:active { transform:scale(0.975); }
button:disabled { opacity:0.45; cursor:default; box-shadow:none; }
.status-flash { color:var(--accent); font-size:12px; margin-top:8px; min-height:15px; }
details summary { cursor:pointer; color:var(--muted); font-size:12px; padding:7px 0; user-select:none;
  transition:color 140ms; border-radius:6px; }
details summary:hover { color:var(--text); }
details[open] summary { margin-bottom:2px; }

.empty { color:var(--muted); text-align:center; padding:30px 16px; font-size:13.5px; line-height:1.75; }
.empty code { font-family:var(--mono); font-size:12px; color:var(--dim); }
footer { color:var(--dim); font-size:10.5px; text-align:center; margin-top:34px; font-family:var(--mono); opacity:0.8; }
[hidden] { display:none !important; }

/* ---------- responsive: sidebar folds into a top bar ---------- */
@media (max-width: 720px) {
  .pill .detail { display:none; }
  .topbar h1 { font-size:16px; }
  .app { flex-direction:column; }
  .sidebar { width:auto; height:auto; position:static; flex-direction:row; flex-wrap:wrap;
    align-items:center; padding:12px 14px; gap:5px; border-right:none; border-bottom:1px solid rgba(255,255,255,0.045); }
  .brand { padding:2px 10px 2px 2px; }
  .nav-label, .sidebar-foot { display:none; }
  .main { padding:16px 14px 56px; }
  .card { padding:18px 18px; border-radius:16px; }
  .figures { flex-wrap:wrap; }
  .fig { flex:1 1 40%; }
  .fig b { font-size:34px; }
  .msg { max-width:93%; }
  .act-task { white-space:normal; }
  .act-row { flex-wrap:wrap; }
}
`;

// the night sky behind the console header — texture from the subject's own world.
// deterministic positions (no flicker between reloads), sparse and quiet on purpose.
function skyline(): string {
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const stars: string[] = [];
  for (let i = 0; i < 54; i++) {
    const x = rnd() * 100;
    const y = rnd() * 100;
    const r = 0.4 + rnd() * 0.9;
    const o = 0.1 + rnd() * 0.38;
    stars.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="#cfd8ea" fill-opacity="${o.toFixed(2)}"/>`);
  }
  return `<svg class="skyline" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${stars.join("")}</svg>`;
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

export function renderPage(model: ConsoleModel, generatedAt: Date): string {
  const { digest, escalations, directions, activity, status, aggregation, timeline } = model;
  const awaiting = escalations.filter((e) => !e.answered).length;
  const directionCount = directions.reduce((s, f) => s + f.entries.length, 0);

  const statsSection = renderStatsSection(aggregation, timeline, digest, activity, generatedAt);
  const chatSection = renderChatSection(directions, escalations, digest);

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>nightcrew — operator console</title>
<style>${PAGE_CSS}</style></head><body>
<div class="app">
<nav class="sidebar">
  <div class="brand"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.2 14.2A8.5 8.5 0 0 1 9.8 3.8a8.5 8.5 0 1 0 10.4 10.4Z" fill="var(--accent)" fill-opacity="0.9"/></svg><div><b>nightcrew</b><span>operator console</span></div></div>
  <div class="nav-label">console</div>
  <a class="nav-item" data-view="stats" href="#/stats">overview<span class="count">${aggregation.totals.nights || ""}</span></a>
  <a class="nav-item" data-view="chat" href="#/chat">chat${awaiting ? `<span class="count attn">${awaiting}</span>` : directionCount ? `<span class="count">${directionCount}</span>` : ""}</a>
  <div class="sidebar-foot">the ledger is the source of truth —<br>this page is only a view over runs/</div>
</nav>
<div class="main"><div class="content">
  <div class="topbar">
    ${skyline()}
    <h1>the human half of the loop</h1>
    <div class="spacer"></div>
    ${status ? statusPill(status, generatedAt) : ""}
  </div>
  <section id="view-stats">${statsSection}</section>
  <section id="view-chat">${chatSection}</section>
  <footer>generated ${generatedAt.toISOString()} · grep the ledger and this page agrees</footer>
</div></div>
</div>
<script>
function syncView() {
  const v = location.hash === '#/chat' ? 'chat' : 'stats';
  document.getElementById('view-stats').hidden = v !== 'stats';
  document.getElementById('view-chat').hidden = v !== 'chat';
  document.querySelectorAll('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.view === v));
}
window.addEventListener('hashchange', syncView);
syncView();
async function postForm(form, url, payload, okText) {
  const btn = form.querySelector('button');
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
function sendAnswer(form) {
  return postForm(form, '/answer', { escalation: form.escalation.value, answer: form.answer.value }, 'committed to the ledger — reloading');
}
function sendDirection(form) {
  return postForm(form, '/direction', { direction: form.direction.value }, 'direction committed — the crew reads it tonight');
}
</script>
</body></html>`;
}

