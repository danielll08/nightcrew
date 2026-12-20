import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { writeDirection, readRecentDirections, type DirectionFile } from "./operator-direction.ts";
import { readRecentActivity, readShiftStatus, type CycleEntry, type ShiftStatus } from "./ledger-activity.ts";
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
    .filter((l) => l.length > 0);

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
:root { --bg:#0d1117; --panel:#161b22; --border:#30363d; --text:#e6edf3; --muted:#8b949e;
  --green:#56d364; --amber:#d29922; --blue:#79c0ff; --dim:#5d7a66; }
* { box-sizing: border-box; }
html { background: var(--bg); }
body { margin:0; color:var(--text); background:
  radial-gradient(circle at 20% -10%, rgba(121,192,255,0.10), transparent 34rem),
  radial-gradient(circle at 85% 0%, rgba(86,211,100,0.07), transparent 28rem), var(--bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; line-height:1.55;
  font-size: 15px; }
.shell { width: min(760px, calc(100% - 24px)); margin: 0 auto; padding: 22px 0 60px; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 14px;
  padding: 18px 20px; margin: 14px 0; }
h1 { font-size: 20px; margin: 6px 0 2px; letter-spacing: -0.01em; }
.sub { color: var(--muted); font-size: 12.5px; }
.digest-head { display:flex; flex-wrap:wrap; gap:8px 18px; margin-top:12px; }
.metric b { color: var(--green); font-size: 17px; }
.metric span { display:block; color: var(--muted); font-size: 11px; }
.happened p { margin: 8px 0; color:#c8cdd4; font-size: 13.5px; }
.bubble { border-radius: 14px; padding: 13px 16px; margin: 12px 0; font-size: 14px; }
.crew { background: rgba(22,27,34,0.9); border: 1px solid var(--border); border-left: 3px solid var(--amber); }
.crew .who { color: var(--amber); font-size: 11px; letter-spacing: 0.06em; display:block; margin-bottom:5px; }
.you { background: rgba(86,211,100,0.07); border: 1px solid #1f3a28; border-right: 3px solid var(--green); margin-left: 8%; }
.you .who { color: var(--green); font-size: 11px; letter-spacing: 0.06em; display:block; margin-bottom:5px; }
.answered-tag { color: var(--green); font-size: 11.5px; }
.open-tag { color: var(--amber); font-size: 11.5px; }
textarea { width: 100%; min-height: 68px; margin-top: 10px; padding: 10px 12px; color: var(--text);
  background: #0d1117; border: 1px solid var(--border); border-radius: 10px; resize: vertical;
  font-family: inherit; font-size: 13.5px; }
textarea:focus { outline: none; border-color: var(--blue); }
button { margin-top: 8px; padding: 9px 20px; background: rgba(86,211,100,0.14); color: var(--green);
  border: 1px solid #2f5c3e; border-radius: 10px; font-family: inherit; font-weight: 700; font-size: 13.5px; cursor: pointer; }
button:hover { background: rgba(86,211,100,0.22); }
button:disabled { opacity: 0.4; cursor: default; }
.stat-row { display:flex; flex-wrap:wrap; gap:6px 16px; color:var(--muted); font-size:12px; margin-top:10px; }
.stat-row b { color: #c8cdd4; font-weight: 600; }
.hint { color: var(--muted); font-size: 11.5px; margin-top: 6px; }
.empty { color: var(--muted); text-align:center; padding: 30px 10px; }
footer { color: var(--dim); font-size: 11px; text-align: center; margin-top: 26px; }
.status-flash { color: var(--green); font-size: 12.5px; margin-top:6px; min-height: 16px; }
.direction-card { border-color: #2f5c3e; }
.direction-card h1 { color: var(--green); }
.live-strip { display:flex; align-items:center; gap:9px; padding:10px 16px; border-radius:11px;
  font-size:13px; margin:12px 0 2px; border:1px solid var(--border); background:var(--panel); color:var(--muted); }
.live-strip b { color:var(--text); flex:none; white-space:nowrap; }
.live-strip .dot { width:9px; height:9px; border-radius:50%; background:#3d4450; flex:none; }
.live-strip.running { border-color:#2f5c3e; color:#9dd7a8; }
.live-strip.running .dot { background:var(--green); box-shadow:0 0 8px rgba(86,211,100,0.7); animation:pulse 2s infinite; }
.live-strip.running b { color:var(--green); }
.live-strip.completed { border-color:#2b4a6b; color:#9db8d4; }
.live-strip.completed .dot { background:var(--blue); }
.live-strip.completed b { color:var(--blue); }
@keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.45; } }
.activity h1 { font-size:16px; }
.act-row { display:flex; align-items:baseline; gap:9px; padding:5px 2px; font-size:12.5px;
  border-bottom:1px solid rgba(48,54,61,0.4); font-family:'JetBrainsMono NF', ui-monospace, monospace; }
.act-row:last-child { border-bottom:none; }
.act-when { color:var(--dim); flex:none; width:72px; font-size:11px; }
.act-cycle { color:var(--muted); flex:none; font-size:11px; }
.act-task { color:#b9c0c9; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.badge { flex:none; font-size:10px; font-weight:700; padding:2px 8px; border-radius:6px; letter-spacing:0.03em; }
.badge.merged { background:rgba(86,211,100,0.14); color:var(--green); }
.badge.refused { background:rgba(248,81,73,0.12); color:#f85149; }
.badge.quota { background:rgba(210,153,34,0.13); color:var(--amber); }
.badge.failed { background:rgba(248,81,73,0.12); color:#f85149; }
.badge.open { background:rgba(121,192,255,0.12); color:var(--blue); }
.badge.idle { background:rgba(139,148,158,0.1); color:var(--muted); }
@media (max-width: 600px) { .act-task { white-space:normal; } .act-row { flex-wrap:wrap; } }
.bubble.you.dir { margin: 10px 0 10px 8%; }
.evidence-line { color: var(--dim); font-size: 10.5px; margin-top: 5px; font-family: 'JetBrainsMono NF', ui-monospace, monospace; }
`;

function relTime(iso: string, now: Date): string {
  const mins = Math.round((now.getTime() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function renderLiveStrip(status: ShiftStatus, generatedAt: Date): string {
  if (status.phase === "running") {
    const mins = status.minutesSinceLastCycle !== undefined ? Math.round(status.minutesSinceLastCycle) : "?";
    return `<div class="live-strip running"><span class="dot"></span><b>shift running</b> — cycle ${status.cycleSeq ?? "?"} · delegations used ${status.delegationsUsed ?? "?"}/${esc(process.env.NIGHT_MAX_DELEGATIONS || "3")} · last cycle ${mins} min ago · the crew is working right now</div>`;
  }
  if (status.phase === "completed") {
    return `<div class="live-strip completed"><span class="dot"></span><b>shift completed</b> — the report is below · last cycle ${status.lastCycleAt ? relTime(status.lastCycleAt, generatedAt) : "unknown"} · next shift when the loop starts again</div>`;
  }
  return `<div class="live-strip quiet"><span class="dot"></span><b>quiet</b> — no active shift · the crew writes here when the loop runs</div>`;
}

function renderActivity(entries: CycleEntry[], generatedAt: Date): string {
  if (!entries.length) return "";
  // collapse consecutive rows that tell the exact same story (same outcome, same task) —
  // a night stuck against a quota wall is one row saying "×9", not nine identical rows.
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
  const rows = groups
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
      const task = e.triageTask ? esc(e.triageTask.length > 110 ? e.triageTask.slice(0, 110) + "…" : e.triageTask) : "";
      const cycleSpan =
        count > 1
          ? `${esc(last.cycleId.replace(/cyc-\d{8}-/, "#"))}–${esc(e.cycleId.replace(/cyc-\d{8}-/, "#"))}`
          : esc(e.cycleId.replace(/cyc-\d{8}-/, "#"));
      const countChip = count > 1 ? `<span class="badge idle">×${count}</span>` : "";
      return `<div class="act-row"><span class="act-when">${relTime(e.at, generatedAt)}</span>${countChip}${outcomeBadge}<span class="act-cycle">${cycleSpan}</span><span class="act-task">${task}</span></div>`;
    })
    .join("");
  return `<div class="card activity"><h1>activity — from the ledger, newest first</h1>
    <div class="sub">what the crew actually did, re-read from runs/nightshift-*.md every time you open this page</div>
    ${rows}</div>`;
}

export function renderPage(digest: MorningDigest | null, escalations: Escalation[], generatedAt: Date, directions: DirectionFile[] = [], activity: CycleEntry[] = [], status: ShiftStatus | null = null): string {
  const dirBubbles = directions
    .flatMap((f) => f.entries.map((e) => ({ ...e, file: f.file })))
    .sort((a, b) => a.when.localeCompare(b.when))
    .map(
      (d) => `
    <div class="bubble you dir"><span class="who">you — direction · ${esc(d.when)}</span>${mdLite(d.text)}
      <div class="evidence-line">evidence: runs/${esc(d.file)} — the crew's scan reads this file within two days of writing</div>
    </div>`,
    )
    .join("");
  const directionBlock = `<div class="card direction-card">
    <h1>direction for the crew</h1>
    <div class="sub">what should the night shift lean toward? written into runs/operator-direction-&lt;date&gt;.md — the same public ledger, your own words. the scan picks it up within two days; triage still chooses the concrete work, the guard still decides what merges.</div>
    ${dirBubbles}
    <form onsubmit="return sendDirection(this)">
      <textarea name="direction" placeholder="e.g. lean on the remaining regex debt in event-stream — or whatever matters to you, in your own words" required></textarea>
      <button type="submit">commit direction</button>
      <div class="status-flash"></div>
    </form>
  </div>`;
  const digestBlock = digest
    ? `<div class="card">
      <h1>morning digest — ${esc(digest.date)}</h1>
      <div class="sub">${esc(digest.path)} — written by the crew, rendered as-is</div>
      <div class="digest-head">
        ${digest.cycles ? `<div class="metric"><b>${esc(digest.cycles)}</b><span>cycles</span></div>` : ""}
        ${digest.elapsedHours ? `<div class="metric"><b>${esc(digest.elapsedHours)}h</b><span>shift length</span></div>` : ""}
        <div class="metric"><b>${escalations.filter((e) => !e.answered).length}</b><span>awaiting you</span></div>
        <div class="metric"><b>${escalations.filter((e) => e.answered).length}</b><span>answered</span></div>
      </div>
      ${digest.stats.length ? `<div class="stat-row">${digest.stats.map(([k, v]) => `<span><b>${esc(k)}</b> ${esc(v)}</span>`).join("")}</div>` : ""}
    </div>
    ${digest.happened ? `<div class="card happened"><p>${mdLite(digest.happened)}</p></div>` : ""}`
    : `<div class="card empty">no morning report yet — the crew writes runs/morning-report-*.md when a shift completes.<br>run <code>npm run night</code> first; this page renders whatever the ledger holds, nothing more.</div>`;

  const escBlocks = escalations.length
    ? escalations
        .map(
          (e, i) => `
    <div class="bubble crew">
      <span class="who">crew — escalation ${i + 1} · ${e.answered ? `<span class="answered-tag">answered ✓${e.evidenceFile ? ` — evidence: runs/${esc(e.evidenceFile)}` : ""}</span>` : '<span class="open-tag">awaiting your answer</span>'}</span>
      ${mdLite(e.text)}
      ${e.answers.map((a) => `<div class="bubble you"><span class="who">you — ${esc(a.when)}</span>${mdLite(a.text)}</div>`).join("")}
      <details${e.answered ? "" : " open"}>
        <summary class="hint">${e.answered ? "add to your answer" : "answer this — written into runs/human-response, the public ledger"}</summary>
        <form onsubmit="return sendAnswer(this)">
          <input type="hidden" name="escalation" value="${esc(e.text)}">
          <textarea name="answer" placeholder="your answer, in your own words — it lands verbatim in the ledger" required></textarea>
          <button type="submit">commit answer</button>
          <div class="status-flash"></div>
        </form>
      </details>
    </div>`,
        )
        .join("")
    : digest
      ? `<div class="card empty">nothing needs you — the crew reported no escalations.</div>`
      : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>nightcrew — operator inbox</title>
<style>${PAGE_CSS}</style></head><body><main class="shell">
<div class="sub" style="margin-bottom:4px">nightcrew — operator console · the human half of the loop</div>
${status ? renderLiveStrip(status, generatedAt) : ""}
${directionBlock}
${digestBlock}
${escBlocks}
${renderActivity(activity, generatedAt)}
<footer>the ledger is the source of truth — this page is only a view over runs/ · generated ${generatedAt.toISOString()}</footer>
</main>
<script>
async function sendAnswer(form) {
  const btn = form.querySelector('button');
  const status = form.querySelector('.status-flash');
  btn.disabled = true;
  try {
    const res = await fetch('/answer', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ escalation: form.escalation.value, answer: form.answer.value }) });
    const data = await res.json();
    if (res.ok && data.ok) {
      status.textContent = 'committed to the ledger — reloading';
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
async function sendDirection(form) {
  const btn = form.querySelector('button');
  const status = form.querySelector('.status-flash');
  btn.disabled = true;
  try {
    const res = await fetch('/direction', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ direction: form.direction.value }) });
    const data = await res.json();
    if (res.ok && data.ok) {
      status.textContent = 'direction committed — the crew reads it tonight';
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

export function buildModel(runsDir: string) {
  const digest = latestMorningReport(runsDir);
  const responses = loadResponses(runsDir);
  const escalations = digest ? buildEscalations(digest, responses) : [];
  const directions = readRecentDirections(runsDir);
  const activity = readRecentActivity(runsDir, 60);
  const stateDir = process.env.NIGHT_STATE_DIR || join(REPO_ROOT, ".omega");
  const status = readShiftStatus(runsDir, stateDir);
  return { digest, escalations, directions, activity, status };
}

export function createInboxServer(runsDir = RUNS_DIR()): Server {
  return createServer((req, res) => {
    void (async () => {
      try {
        if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
          const { digest, escalations, directions, activity, status } = buildModel(runsDir);
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(renderPage(digest, escalations, new Date(), directions, activity, status));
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
