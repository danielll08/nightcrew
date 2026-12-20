import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { writeDirection, readRecentDirections, type DirectionFile } from "./operator-direction.ts";
import {
  readRecentActivity,
  readShiftStatus,
  aggregateNights,
  shiftTimeline,
  type CycleEntry,
  type ShiftStatus,
  type NightAggregation,
} from "./ledger-activity.ts";
import { svgBurndown, svgOutcomeBars, svgTickTimeline } from "./console-charts.ts";
import { pathToFileURL } from "node:url";

const REPO_ROOT = process.cwd();
export const RUNS_DIR = () => process.env.NIGHT_RUNS_DIR || join(REPO_ROOT, "runs");
export const INBOX_PORT = () => Number.parseInt(process.env.NIGHT_INBOX_PORT || "7749");
export const INBOX_HOST = () => process.env.NIGHT_INBOX_HOST || "127.0.0.1";

export interface MorningDigest {
  date: string;
  path: string;
  elapsedHours: string;
  cycles: string;
  happened: string;
  needsAttention: string[];
  stats: Array<[string, string]>;
}

export interface Escalation {
  text: string;
  answered: boolean;
  evidenceFile?: string;
  answers: Array<{ when: string; text: string }>;
}

// ---------- parsing: the ledger is the source of truth ----------

function stripMd(s: string): string {
  return s.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/`([^`]+)`/g, "$1").trim();
}

function normalize(s: string): string {
  return stripMd(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

// The morning report is composed by a model each night, and four nights of production
// ledger show four different title/heading spellings ("# Morning Report: Nightshift …",
// "# Night Shift Report: …", no title at all, headings lowercased or carrying "— …"
// suffixes). The ledger is immutable history, so the reader is what adapts: tolerant
// extraction, date from anywhere in the first heading or from the filename, section
// keys matched case-insensitively after stripping suffixes. A report that exists is
// evidence — it never fails to parse for spelling alone.
export function parseMorningReport(md: string, path: string): MorningDigest | null {
  const titleMatch = md.match(/^#\s+.*?(\d{4}-\d{2}-\d{2})/m);
  const fileMatch = path.match(/(\d{4}-\d{2}-\d{2})/);
  const date = titleMatch?.[1] ?? fileMatch?.[1];
  if (!date) return null;
  const pick = (re: RegExp): string => {
    const m = md.match(re);
    return m ? m[1].trim() : "";
  };
  const elapsedHours = pick(/\*\*Elapsed Hours:\*\*\s*([\d.]+)/);
  const cycles = pick(/\*\*Cycles Completed:\*\*\s*(\d+)/);

  const sections: Record<string, string> = {};
  const parts = md.split(/^## /m);
  for (const part of parts.slice(1)) {
    const nl = part.indexOf("\n");
    if (nl === -1) continue;
    const key = part
      .slice(0, nl)
      .trim()
      .toLowerCase()
      .split("—")[0]
      .trim();
    if (!sections[key]) sections[key] = part.slice(nl + 1).trim();
  }

  const needsRaw = sections["needs your attention"] || "";
  const needsAttention = needsRaw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("*") || l.startsWith("-"))
    .map((l) => stripMd(l.replace(/^[*-]\s+/, "").trim()))
    .filter((l) => l.length > 0)
    // a bare list header ("Critical Action Items:") is report structure, not a message —
    // its nested bullets arrive as their own escalations, so nothing is lost by dropping it
    .filter((l) => !/^[A-Z][^.。!?\n]{2,48}:$/.test(l));

  const statsRaw = sections["stats appendix"] || "";
  const stats: Array<[string, string]> = statsRaw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("*") || l.startsWith("-"))
    .map((l) => l.replace(/^[*-]\s+/, "").trim())
    .map((l): [string, string] => {
      const m = l.match(/\*\*([^*]+)\*\*:?\s*(.*)/);
      return m ? [m[1].trim().replace(/:$/, ""), stripMd(m[2])] : [stripMd(l), ""];
    })
    .filter(([k]) => k.length > 0);

  return {
    date,
    path,
    elapsedHours,
    cycles,
    happened: sections["what happened overnight"] || "",
    needsAttention,
    stats,
  };
}

export function latestMorningReport(runsDir: string): MorningDigest | null {
  if (!existsSync(runsDir)) return null;
  const files = readdirSync(runsDir)
    .filter((f) => /^morning-report-\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .reverse();
  for (const f of files) {
    const parsed = parseMorningReport(readFileSync(join(runsDir, f), "utf-8"), join("runs", f));
    if (parsed) return parsed;
  }
  return null;
}

// ---------- answered-ness: derived from the ledger, never stored ----------

export function loadResponses(runsDir: string): Array<{ file: string; content: string }> {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((f) => /^human-response-.*\.md$/.test(f))
    .sort()
    .map((f) => ({ file: f, content: readFileSync(join(runsDir, f), "utf-8") }));
}

// fuzzy substring containment: does a distinctive span of the escalation appear in the responses?
export function isAnswered(escalation: string, responseContents: string[]): boolean {
  const needle = normalize(escalation);
  if (needle.length < 12) return false;
  const haystack = normalize(responseContents.join("\n"));
  if (!haystack) return false;
  // sliding 5-word windows over the escalation: any verbatim 5-gram in the responses is
  // strong evidence the human quoted it back. conservative direction — false-unanswered
  // is safe (the operator simply sees it as still open), false-answered would hide work.
  const words = needle.split(" ");
  if (words.length < 5) return haystack.includes(needle);
  for (let i = 0; i + 5 <= words.length; i++) {
    const gram = words.slice(i, i + 5).join(" ");
    if (haystack.includes(gram)) return true;
  }
  return false;
}

export function parseAnswers(responseContents: string[], escalation: string): Array<{ when: string; text: string }> {
  // answers written through the inbox are structured: "## <iso> — operator answer\n\n> <quote>\n\n<text>"
  const out: Array<{ when: string; text: string }> = [];
  const probe = normalize(escalation).slice(0, 40);
  for (const content of responseContents) {
    const blocks = content.split(/^## /m).slice(1);
    for (const block of blocks) {
      const nl = block.indexOf("\n");
      if (nl === -1) continue;
      const head = block.slice(0, nl).trim();
      const body = block.slice(nl + 1).trim();
      if (!head.includes("operator answer")) continue;
      if (probe.length >= 20 && !normalize(body).includes(probe.slice(0, 40))) continue;
      const quoteEnd = body.indexOf("\n\n");
      const answerText = quoteEnd === -1 ? body : body.slice(quoteEnd).trim();
      out.push({ when: head.replace("— operator answer", "").trim(), text: answerText });
    }
  }
  return out;
}

export function buildEscalations(digest: MorningDigest, responses: Array<{ file: string; content: string }>): Escalation[] {
  return digest.needsAttention.map((text) => {
    const evidenceFile = responses.find((r) => isAnswered(text, [r.content]))?.file;
    return {
      text,
      answered: evidenceFile !== undefined,
      evidenceFile,
      answers: parseAnswers(responses.map((r) => r.content), text),
    };
  });
}

// ---------- writing answers: appending to the public ledger ----------

export function writeAnswer(escalation: string, answer: string, runsDir: string, now = new Date()): string {
  const date = now.toISOString().split("T")[0];
  const file = join(runsDir, `human-response-${date}.md`);
  const quote = escalation.length > 200 ? escalation.slice(0, 200) + "…" : escalation;
  if (!existsSync(file)) {
    writeFileSync(file, `# Human response — nightshift ledger\n\nWritten through the operator inbox (npm run inbox). Same public ledger,\nsame family of format as the hand-written responses.\n`);
  }
  const entry = `\n## ${now.toISOString()} — operator answer\n\n> ${quote}\n\n${answer.trim()}\n`;
  appendFileSync(file, entry);
  return file;
}

// ---------- rendering ----------

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function mdLite(s: string): string {
  return esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\n{2,}/g, "</p><p>")
    .replace(/\n/g, "<br>");
}

const PAGE_CSS = `
:root {
  --bg: #1b1a17; --surface: #242220; --surface-2: #2c2a26; --surface-3: #33302b;
  --text: #e8e6e1; --muted: #a39d91; --dim: #6f6a5f;
  --accent: #7ec58a; --accent-soft: rgba(126,197,138,0.13);
  --amber: #cfa35c; --amber-soft: rgba(207,163,92,0.13);
  --red: #d4837a; --red-soft: rgba(212,131,122,0.12);
  --blue: #8ba7c7; --blue-soft: rgba(139,167,199,0.12);
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
* { box-sizing: border-box; }
html { background: var(--bg); }
::selection { background: rgba(126,197,138,0.28); color: var(--text); }
body { margin:0; color:var(--text); background:var(--bg); font-family:var(--sans);
  line-height:1.55; font-size:15px; -webkit-font-smoothing:antialiased; }
.app { display:flex; min-height:100vh; }

/* ---------- sidebar ---------- */
.sidebar { width:196px; flex:none; padding:22px 12px; display:flex; flex-direction:column; gap:2px;
  position:sticky; top:0; height:100vh; }
.brand { padding:2px 10px 18px; }
.brand b { font-size:15.5px; font-weight:650; letter-spacing:-0.01em; display:block; }
.brand span { font-family:var(--mono); font-size:10px; color:var(--dim); letter-spacing:0.02em; }
.nav-item { display:flex; align-items:baseline; gap:8px; padding:8px 10px; border-radius:10px;
  color:var(--muted); text-decoration:none; font-size:13.5px; font-weight:500; transition:background 140ms, color 140ms; }
.nav-item:hover { background:var(--surface); color:var(--text); }
.nav-item.active { background:var(--surface-2); color:var(--text); }
.nav-item .count { margin-left:auto; font-family:var(--mono); font-size:10.5px; color:var(--dim);
  background:var(--surface); padding:1px 7px; border-radius:8px; min-width:20px; text-align:center; }
.nav-item.active .count { background:var(--surface-3); color:var(--muted); }
.nav-item .count.attn { color:var(--amber); background:var(--amber-soft); }
.nav-label { font-size:10px; letter-spacing:0.09em; text-transform:uppercase; color:var(--dim);
  padding:14px 10px 5px; }
.sidebar-foot { margin-top:auto; padding:12px 10px 2px; font-family:var(--mono); font-size:9.5px;
  color:var(--dim); line-height:1.7; }

/* ---------- main ---------- */
.main { flex:1; min-width:0; padding:20px 26px 70px; }
.content { max-width:860px; margin:0 auto; }
.topbar { display:flex; align-items:center; gap:12px; margin-bottom:18px; }
.topbar h1 { font-size:17px; font-weight:650; margin:0; letter-spacing:-0.01em; }
.topbar .spacer { flex:1; }

/* live status pill — the pulse, visible in both sections */
.pill { display:inline-flex; align-items:center; gap:7px; padding:5px 12px; border-radius:99px;
  font-size:12px; font-weight:550; background:var(--surface); color:var(--muted); }
.pill .dot { width:7px; height:7px; border-radius:50%; background:var(--dim); flex:none; }
.pill.running { color:var(--accent); background:var(--accent-soft); }
.pill.running .dot { background:var(--accent); animation:pulse 2s infinite; }
.pill.completed { color:var(--blue); background:var(--blue-soft); }
.pill.completed .dot { background:var(--blue); }
@keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.4; } }
.pill .detail { font-weight:400; color:inherit; opacity:0.75; font-size:11.5px; }

/* ---------- cards & figures ---------- */
.card { background:var(--surface); border-radius:18px; padding:20px 22px; margin:0 0 14px;
  box-shadow:0 1px 2px rgba(0,0,0,0.18), 0 8px 24px rgba(0,0,0,0.12); }
.card h2 { font-size:14px; font-weight:650; margin:0 0 2px; letter-spacing:-0.005em; }
.card .sub { color:var(--muted); font-size:12px; margin-bottom:12px; line-height:1.5; }
.card .sub code { font-family:var(--mono); font-size:11px; color:var(--dim); }

.figures { display:flex; gap:8px; padding:6px 0 2px; }
.fig { flex:1; min-width:0; }
.fig b { display:block; font-size:32px; font-weight:300; letter-spacing:-0.02em; line-height:1.1;
  font-variant-numeric:tabular-nums; }
.fig b em { font-style:normal; font-size:15px; font-weight:450; color:var(--muted); margin-left:2px; }
.fig span { display:block; font-size:11px; color:var(--muted); margin-top:5px; }
.fig .delta { font-family:var(--mono); font-size:10px; margin-left:7px; font-weight:600; }
.fig .delta.up { color:var(--accent); }
.fig .delta.down { color:var(--red); }
.fig .delta.flat { color:var(--dim); }

.chart { width:100%; height:auto; display:block; color:var(--muted); }
.burndown-line { stroke:var(--accent); opacity:0.85; }
.burndown-area { color:var(--accent); }
.burndown-dot { fill:var(--accent); }
.burndown-num { fill:var(--accent); }
.ob-merged { fill:var(--accent); }
.ob-refused { fill:var(--red); opacity:0.55; }
.ob-quota { fill:var(--amber); opacity:0.45; }
.ob-failed { fill:var(--red); opacity:0.8; }
.ob-idle { fill:var(--muted); opacity:0.22; }
.tt-merged { stroke:var(--accent); }
.tt-refused { stroke:var(--red); opacity:0.7; }
.tt-quota-skipped { stroke:var(--amber); opacity:0.55; }
.tt-cli-failed { stroke:var(--red); }
.tt-delegated-open { stroke:var(--blue); opacity:0.8; }
.tt-idle-or-wait { stroke:var(--muted); opacity:0.4; }
.legend { display:flex; flex-wrap:wrap; gap:6px 14px; margin-top:10px; font-size:11px; color:var(--muted); }
.legend i { display:inline-block; width:8px; height:8px; border-radius:3px; margin-right:5px; vertical-align:0; }

/* ---------- digest ---------- */
.digest-prose { max-width:68ch; font-size:14px; color:#cfcbc2; }
.digest-prose p { margin:9px 0; }
.digest-stats { display:flex; flex-wrap:wrap; gap:6px; margin-top:12px; }
.spill { font-family:var(--mono); font-size:10.5px; color:var(--muted); background:var(--surface-2);
  padding:3px 9px; border-radius:8px; }
.spill b { color:var(--text); font-weight:550; }

/* ---------- activity feed ---------- */
.act-row { display:flex; align-items:baseline; gap:9px; padding:5.5px 2px; font-size:12.5px;
  border-bottom:1px solid rgba(255,255,255,0.04); font-family:var(--mono); }
.act-row:last-child { border-bottom:none; }
.act-when { color:var(--dim); flex:none; width:70px; font-size:10.5px; }
.act-cycle { color:var(--muted); flex:none; font-size:10.5px; }
.act-task { color:#c4bfb4; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11.5px; }
.badge { flex:none; font-size:9.5px; font-weight:700; padding:2px 8px; border-radius:7px; letter-spacing:0.02em; }
.badge.merged { background:var(--accent-soft); color:var(--accent); }
.badge.refused { background:var(--red-soft); color:var(--red); }
.badge.quota { background:var(--amber-soft); color:var(--amber); }
.badge.failed { background:var(--red-soft); color:var(--red); }
.badge.open { background:var(--blue-soft); color:var(--blue); }
.badge.idle { background:rgba(163,157,145,0.1); color:var(--muted); }

/* ---------- chat ---------- */
.thread { display:flex; flex-direction:column; gap:10px; margin:4px 0 6px; }
.msg { max-width:82%; padding:11px 15px; border-radius:16px; font-size:13.5px; line-height:1.55; }
.msg .who { display:block; font-size:10px; letter-spacing:0.05em; margin-bottom:4px; font-family:var(--mono); }
.msg.crew { align-self:flex-start; background:var(--surface-2); color:var(--text);
  border-bottom-left-radius:5px; }
.msg.crew .who { color:var(--amber); }
.msg.you { align-self:flex-end; background:var(--accent-soft); color:var(--text);
  border-bottom-right-radius:5px; }
.msg.you .who { color:var(--accent); text-align:right; }
.msg .evidence-line { font-family:var(--mono); font-size:9.5px; color:var(--dim); margin-top:6px; }
.msg p { margin:6px 0; }
.answered-tag { color:var(--accent); }
.open-tag { color:var(--amber); }

.composer textarea, .replybox textarea { width:100%; min-height:64px; padding:11px 13px; color:var(--text);
  background:var(--bg); border:1px solid var(--surface-3); border-radius:12px; resize:vertical;
  font-family:var(--sans); font-size:13.5px; line-height:1.5; transition:border-color 150ms; }
textarea:focus { outline:none; border-color:var(--accent); }
textarea::placeholder { color:var(--dim); }
button { margin-top:9px; padding:9px 20px; background:var(--accent); color:#16210f;
  border:none; border-radius:11px; font-family:var(--sans); font-weight:650; font-size:13px;
  cursor:pointer; transition:filter 140ms, transform 100ms; }
button:hover { filter:brightness(1.09); }
button:active { transform:scale(0.98); }
button:disabled { opacity:0.45; cursor:default; }
.status-flash { color:var(--accent); font-size:12px; margin-top:7px; min-height:15px; }
details summary { cursor:pointer; color:var(--muted); font-size:12px; padding:6px 0; user-select:none; }
details summary:hover { color:var(--text); }
details[open] summary { margin-bottom:2px; }

.empty { color:var(--muted); text-align:center; padding:28px 14px; font-size:13.5px; line-height:1.7; }
.empty code { font-family:var(--mono); font-size:12px; color:var(--dim); }
footer { color:var(--dim); font-size:10.5px; text-align:center; margin-top:30px; font-family:var(--mono); }
[hidden] { display:none !important; }

/* ---------- responsive: sidebar folds into a top bar ---------- */
@media (max-width: 720px) {
  .pill .detail { display:none; }
  .topbar h1 { font-size:15px; }
  .app { flex-direction:column; }
  .sidebar { width:auto; height:auto; position:static; flex-direction:row; flex-wrap:wrap;
    align-items:center; padding:10px 12px; gap:4px; }
  .brand { padding:2px 8px 2px 4px; }
  .nav-label, .sidebar-foot { display:none; }
  .main { padding:14px 12px 50px; }
  .figures { flex-wrap:wrap; }
  .fig { flex:1 1 40%; }
  .msg { max-width:92%; }
  .act-task { white-space:normal; }
  .act-row { flex-wrap:wrap; }
}
`;

function relTime(iso: string, now: Date): string {
  const mins = Math.round((now.getTime() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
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

// ---------- chat section ----------

function renderDirectionCard(directions: DirectionFile[]): string {
  const dirBubbles = directions
    .flatMap((f) => f.entries.map((e) => ({ ...e, file: f.file })))
    .sort((a, b) => a.when.localeCompare(b.when))
    .map(
      (d) => `
    <div class="msg you"><span class="who">you — direction · ${esc(d.when)}</span>${mdLite(d.text)}
      <div class="evidence-line">evidence: runs/${esc(d.file)} — the scan reads this file within two days of writing</div>
    </div>`,
    )
    .join("");
  return `<div class="card composer">
  <h2>direction for the crew</h2>
  <div class="sub">what should the night shift lean toward? written into <code>runs/operator-direction-&lt;date&gt;.md</code> — the same public ledger, your own words. the scan picks it up within two days; triage still chooses the concrete work, the guard still decides what merges.</div>
  ${dirBubbles ? `<div class="thread">${dirBubbles}</div>` : ""}
  <form onsubmit="return sendDirection(this)">
    <textarea name="direction" placeholder="e.g. lean on the remaining regex debt in event-stream — or whatever matters to you, in your own words" required></textarea>
    <button type="submit">commit direction</button>
    <div class="status-flash"></div>
  </form>
</div>`;
}

function renderThreads(escalations: Escalation[], digest: MorningDigest | null): string {
  if (!escalations.length) {
    return digest ? `<div class="card empty">nothing needs you — the crew reported no escalations.</div>` : "";
  }
  const threads = escalations
    .map((e, i) => {
      const state = e.answered
        ? `<span class="answered-tag">answered ✓${e.evidenceFile ? ` — evidence: runs/${esc(e.evidenceFile)}` : ""}</span>`
        : '<span class="open-tag">awaiting your answer</span>';
      const answers = e.answers
        .map((a) => `<div class="msg you"><span class="who">you — ${esc(a.when)}</span>${mdLite(a.text)}</div>`)
        .join("");
      return `<div class="card">
      <div class="thread">
        <div class="msg crew"><span class="who">crew — escalation ${i + 1} · ${state}</span>${mdLite(e.text)}</div>
        ${answers}
      </div>
      <details${e.answered ? "" : " open"} class="replybox">
        <summary>${e.answered ? "add to your answer" : "answer this — written into runs/human-response, the public ledger"}</summary>
        <form onsubmit="return sendAnswer(this)">
          <input type="hidden" name="escalation" value="${esc(e.text)}">
          <textarea name="answer" placeholder="your answer, in your own words — it lands verbatim in the ledger" required></textarea>
          <button type="submit">commit answer</button>
          <div class="status-flash"></div>
        </form>
      </details>
    </div>`;
    })
    .join("");
  return threads;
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

  const statsSection = `${renderFigures(aggregation)}${renderBurndown(aggregation)}${renderOutcomes(aggregation)}${renderShiftStrip(timeline)}${renderDigest(digest)}${renderActivity(activity, generatedAt)}`;
  const chatSection = `${renderDirectionCard(directions)}${renderThreads(escalations, digest)}`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>nightcrew — operator console</title>
<style>${PAGE_CSS}</style></head><body>
<div class="app">
<nav class="sidebar">
  <div class="brand"><b>nightcrew</b><span>operator console</span></div>
  <div class="nav-label">console</div>
  <a class="nav-item" data-view="stats" href="#/stats">overview<span class="count">${aggregation.totals.nights || ""}</span></a>
  <a class="nav-item" data-view="chat" href="#/chat">chat${awaiting ? `<span class="count attn">${awaiting}</span>` : directionCount ? `<span class="count">${directionCount}</span>` : ""}</a>
  <div class="sidebar-foot">the ledger is the source of truth —<br>this page is only a view over runs/</div>
</nav>
<div class="main"><div class="content">
  <div class="topbar">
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


// ---------- the server ----------

function readBody(req: IncomingMessage, limit = 16384): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > limit) {
        reject(new Error("body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

export function buildModel(runsDir: string): ConsoleModel {
  const digest = latestMorningReport(runsDir);
  const responses = loadResponses(runsDir);
  const escalations = digest ? buildEscalations(digest, responses) : [];
  const directions = readRecentDirections(runsDir);
  const activity = readRecentActivity(runsDir, 60);
  const stateDir = process.env.NIGHT_STATE_DIR || join(REPO_ROOT, ".omega");
  const status = readShiftStatus(runsDir, stateDir);
  const aggregation = aggregateNights(runsDir);
  const timeline = shiftTimeline(runsDir);
  return { digest, escalations, directions, activity, status, aggregation, timeline };
}

export function createInboxServer(runsDir = RUNS_DIR()): Server {
  return createServer((req, res) => {
    void (async () => {
      try {
        if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(renderPage(buildModel(runsDir), new Date()));
          return;
        }
        if (req.method === "GET" && req.url === "/api/model") {
          const model = buildModel(runsDir);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(model));
          return;
        }
        if (req.method === "POST" && req.url === "/answer") {
          const raw = await readBody(req);
          let payload: { escalation?: string; answer?: string };
          try {
            payload = JSON.parse(raw);
          } catch {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "invalid json" }));
            return;
          }
          const escalation = (payload.escalation || "").trim();
          const answer = (payload.answer || "").trim();
          if (!escalation || !answer) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "escalation and answer both required" }));
            return;
          }
          if (answer.length > 4000) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "answer too long (4000 chars max)" }));
            return;
          }
          const file = writeAnswer(escalation, answer, runsDir);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, file }));
          return;
        }
        if (req.method === "POST" && req.url === "/direction") {
          const raw = await readBody(req);
          let payload: { direction?: string };
          try {
            payload = JSON.parse(raw);
          } catch {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "invalid json" }));
            return;
          }
          const direction = (payload.direction || "").trim();
          if (!direction) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "direction required" }));
            return;
          }
          if (direction.length > 2000) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "direction too long (2000 chars max) — direction is a lean, not a specification" }));
            return;
          }
          const file = writeDirection(direction, runsDir);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, file }));
          return;
        }
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      } catch (e: any) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(e.message || e) }));
      }
    })();
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const server = createInboxServer();
  const port = INBOX_PORT();
  const host = INBOX_HOST();
  server.listen(port, host, () => {
    console.log(`nightcrew operator inbox — http://${host}:${port}`);
    console.log(`reading the ledger at ${RUNS_DIR()} — the files are the truth, this is only a view`);
    if (host !== "127.0.0.1") {
      console.log("note: bound beyond localhost — anyone who can reach this port can write into the ledger. your network, your call.");
    }
  });
}
