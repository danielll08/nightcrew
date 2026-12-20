// console-shell.ts — the frame of the operator console: design tokens, sidebar shell,
// the night sky, view switching. Owns the visual system; sections own their content.
import type { DirectionFile } from "./operator-direction.ts";
import type { CycleEntry, ShiftStatus, NightAggregation } from "./ledger-activity.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, relTime } from "./console-shared.ts";
import { renderStatsSection, STATS_CSS } from "./console-stats.ts";
import { renderChatSection, CHAT_CSS } from "./console-chat.ts";

const PAGE_CSS = `
:root {
  --bg: #0e1521;
  --surface: #171f2e;
  --surface-2: #202b3b;
  --surface-3: #29374b;
  --text: #eeede8;
  --muted: #b4bece;
  --dim: #9caac0;
  --accent: #8bd69e;
  --accent-soft: rgba(139,214,158,0.10);
  --accent-line: rgba(139,214,158,0.38);
  --amber: #dec086; --amber-soft: rgba(222,192,134,0.10);
  --red: #e49a96; --red-soft: rgba(228,154,150,0.11);
  --blue: #a3bddb; --blue-soft: rgba(163,189,219,0.10);
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --motion: 180ms ease-out;
  --card-shadow: inset 0 1px rgb(211 226 251 / 7%), 0 8px 20px rgb(5 10 19 / 22%);
}
* { box-sizing:border-box; }
html { background:var(--bg); color-scheme:dark; }
::selection { background:var(--accent); color:var(--bg); }
::-webkit-scrollbar { width:10px; height:10px; }
::-webkit-scrollbar-thumb { background:var(--surface-3); border-radius:6px; border:2px solid var(--bg); }
::-webkit-scrollbar-track { background:transparent; }
body { margin:0; color:var(--text); background:var(--bg);
  font:15px/1.58 var(--sans); font-variant-numeric:tabular-nums; -webkit-font-smoothing:antialiased; }
.app { display:flex; min-height:100vh; }

/* ---------- sidebar ---------- */
.sidebar { width:218px; flex:none; padding:30px 14px 22px; display:flex; flex-direction:column; gap:5px;
  position:sticky; top:0; height:100vh; background:#111927; border-right:1px solid rgb(175 195 226 / 10%); }
.brand { padding:0 10px 22px; display:flex; align-items:center; gap:11px;
  margin-bottom:12px; border-bottom:1px solid rgb(175 195 226 / 10%); }
.brand svg { flex:none; width:32px; height:32px; padding:6px;
  border-radius:8px; background:var(--accent-soft); }
.brand b { font-size:18px; font-weight:680; letter-spacing:-0.025em; display:block; line-height:1.2; }
.brand span { font-size:11px; color:var(--muted); display:block; margin-top:2px; }
.nav-item { position:relative; display:flex; align-items:center; gap:9px; padding:10px 12px; min-height:44px;
  border-radius:9px; color:var(--muted); text-decoration:none; font-size:14px; font-weight:570;
  transition:background-color var(--motion), color var(--motion); }
.nav-item:hover { background:var(--surface-2); color:var(--text); }
.nav-item.active { background:var(--surface-3); color:var(--text); }
.nav-item.active::before { content:""; position:absolute; left:0; top:11px; bottom:11px; width:2px;
  border-radius:2px; background:var(--accent); }
:where(a, button, summary, textarea):focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.nav-item .count { margin-left:auto; min-width:22px; padding:1px 6px; border-radius:5px;
  font:11px/1.5 var(--mono); color:var(--muted); background:rgb(211 226 251 / 8%); text-align:center; }
.nav-item .count:empty { display:none; }
.nav-item .count.attn { color:var(--amber); background:var(--amber-soft); }
.sidebar-foot { margin-top:auto; padding:16px 10px 0; border-top:1px solid rgb(175 195 226 / 10%);
  font-size:11px; color:var(--dim); line-height:1.6; }

/* ---------- main ---------- */
.main { flex:1; min-width:0; padding:0 34px 72px; }
.content { max-width:960px; margin:0 auto; }
.topbar { position:relative; isolation:isolate; display:flex; align-items:center; gap:18px; min-height:118px;
  padding:26px 0; }
.topbar h1 { font-size:clamp(26px, 3vw, 36px); line-height:1.12; font-weight:650;
  margin:0; letter-spacing:-0.038em; text-wrap:balance; }
.topbar .spacer { flex:1; }
.skyline { position:absolute; inset:0 -24px; width:calc(100% + 48px); height:100%;
  z-index:-1; pointer-events:none; background:radial-gradient(ellipse 50% 100% at 50% 0%, #1e304c, transparent); }

/* Animate only a change between views. */
section[id^="view-"].view-entering { animation:viewin 200ms ease-out; }
@keyframes viewin { from { opacity:0.65; transform:translateY(4px); } to { opacity:1; transform:none; } }

/* ---------- shift status ---------- */
.pill { display:inline-flex; flex:none; align-items:center; gap:8px; padding:7px 11px; border-radius:8px;
  font-size:12px; font-weight:620; background:var(--surface-2); color:var(--muted); }
.pill .dot { width:6px; height:6px; border-radius:50%; background:currentColor; flex:none; }
.pill.running { color:var(--accent); background:var(--accent-soft); }
.pill.completed { color:var(--blue); background:var(--blue-soft); }
.pill .detail { padding-left:8px; border-left:1px solid rgb(211 226 251 / 18%);
  color:var(--muted); font-size:11px; font-weight:450; }

/* ---------- cards & figures ---------- */
.card { background:var(--surface); border-radius:18px; padding:24px 26px; margin:0 0 16px;
  box-shadow:var(--card-shadow); }
.card h2 { font-size:19px; line-height:1.25; font-weight:640; margin:0 0 5px; letter-spacing:-0.022em; }
.card .sub { color:var(--muted); font-size:13px; margin-bottom:15px; line-height:1.6; max-width:75ch; }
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
.composer textarea, .replybox textarea { width:100%; min-height:66px; padding:12px 14px; color:var(--text);
  background:var(--bg); border:1px solid #62748e; border-radius:9px; resize:vertical;
  font:14px/1.55 var(--sans); transition:border-color var(--motion); }
.composer textarea:hover, .replybox textarea:hover { border-color:var(--dim); }
.composer textarea:focus, .replybox textarea:focus { border-color:var(--accent); }
textarea::placeholder { color:var(--dim); }
button { margin-top:10px; padding:10px 18px; min-height:44px; background:var(--accent); color:#101f19;
  border:none; border-radius:8px; font-family:var(--sans); font-weight:680; font-size:13px;
  cursor:pointer; transition:background-color var(--motion); }
button:hover:enabled { background:#a5e2b3; }
button:active:enabled { background:#77c58c; }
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
.card .fig b { font-size:clamp(42px, 4.2vw, 58px); font-weight:300; letter-spacing:-0.045em; }
.card .fig span { font-size:13px; }
.card .fig .delta { font-size:11px; margin-left:0; }

@media (max-width: 940px) {
  .pill .detail { display:none; }
}
@media (max-width: 720px) {
  .app { flex-direction:column; }
  .sidebar { width:auto; height:auto; position:static; flex-direction:row; flex-wrap:wrap;
    align-items:center; padding:12px 16px; gap:4px; border-right:none; border-bottom:1px solid rgb(175 195 226 / 10%); }
  .brand { padding:0; margin:0 auto 0 0; border:0; gap:8px; }
  .brand b { font-size:16px; }
  .sidebar-foot { display:none; }
  .nav-item { padding:9px 10px; gap:6px; }
  .nav-item.active::before { left:10px; right:10px; top:auto; bottom:0; width:auto; height:2px; }
  .main { padding:0 16px 48px; }
  .topbar { min-height:100px; }
  .skyline { inset-inline:0; width:100%; }
  .card { padding:18px; border-radius:15px; }
  .card .figures { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:16px; }
  .card .fig b { font-size:42px; }
  .msg { max-width:93%; }
  .act-task { white-space:normal; }
  .act-row { flex-wrap:wrap; }
}
@media (max-width: 480px) {
  .topbar { flex-wrap:wrap; gap:10px; padding:20px 0; }
  .topbar h1 { flex-basis:100%; text-wrap:initial; }
  .topbar .spacer { display:none; }
  .pill .detail { display:inline; }
}
@media (prefers-reduced-motion: reduce) {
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
<style>${PAGE_CSS}${STATS_CSS}${CHAT_CSS}</style></head><body>
<div class="app">
<nav class="sidebar" aria-label="Console">
  <div class="brand"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.2 14.2A8.5 8.5 0 0 1 9.8 3.8a8.5 8.5 0 1 0 10.4 10.4Z" fill="var(--accent)" fill-opacity="0.9"/></svg><div><b>nightcrew</b><span>operator console</span></div></div>
  <a class="nav-item" data-view="stats" href="#/stats">Overview<span class="count">${aggregation.totals.nights || ""}</span></a>
  <a class="nav-item" data-view="chat" href="#/chat">Chat${awaiting ? `<span class="count attn">${awaiting}</span>` : directionCount ? `<span class="count">${directionCount}</span>` : ""}</a>
  <div class="sidebar-foot">Source of truth<br><code>runs/</code> ledger</div>
</nav>
<div class="main"><div class="content">
  <div class="topbar">
    ${skyline()}
    <h1>the human half of the loop</h1>
    <div class="spacer"></div>
    ${status ? statusPill(status, generatedAt) : ""}
  </div>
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
function sendChat(form) {
  if (form.escalation.value) {
    return postForm(form, '/answer', { escalation: form.escalation.value, answer: form.message.value }, 'answer committed to the ledger — reloading');
  }
  return postForm(form, '/direction', { direction: form.message.value }, 'direction committed — the crew reads it tonight');
}
function replyTo(btn) {
  var form = document.getElementById('chat-composer');
  form.escalation.value = btn.dataset.escalation;
  document.getElementById('reply-chip-text').textContent = 'answering: ' + btn.dataset.preview;
  document.getElementById('reply-chip').hidden = false;
  document.getElementById('composer-mode').textContent = 'answering an escalation — verbatim into runs/human-response';
  form.message.placeholder = 'your answer, in your own words';
  form.message.focus();
}
function cancelReply() {
  var form = document.getElementById('chat-composer');
  form.escalation.value = '';
  document.getElementById('reply-chip').hidden = true;
  document.getElementById('composer-mode').textContent = 'steering the crew — committed to runs/operator-direction';
  form.message.placeholder = 'a direction for the crew tonight — your own words, into the public ledger';
}
</script>
</body></html>`;
}

