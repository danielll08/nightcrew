// console-chat.ts — the human half of the loop as a triage floor: the queue on the
// left tells you what is waiting before you read anything; the conversation on the
// right carries the crew's dispatches and your answers; one composer steers the night.
import type { DirectionFile } from "./operator-direction.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, mdLite, codeifyPaths } from "./console-shared.ts";

function youBubble(text: string, when: string, tag: string, evidence: string | null): string {
  return `<div class="msg you">
    <div class="bubble">${mdLite(text)}</div>
    <div class="meta">${tag ? `<span class="tag-direction">${tag}</span>` : ""}${when ? `<span>${esc(when)}</span>` : ""}${evidence ? `<span class="meta-evidence">evidence: runs/${esc(evidence)}</span>` : ""}</div>
  </div>`;
}

function renderTimeline(directions: DirectionFile[], escalations: Escalation[], digest: MorningDigest | null): string {
  const parts: string[] = [];

  // your steering messages come first in the conversation — they are written before the shift
  const dirEntries = directions
    .flatMap((f) => f.entries.map((e) => ({ ...e, file: f.file })))
    .sort((a, b) => a.when.localeCompare(b.when));
  for (const d of dirEntries) {
    parts.push(youBubble(d.text, d.when, "direction", d.file));
  }

  // then the crew reports back — escalations in report order, answers threaded to their question
  escalations.forEach((e, i) => {
    const state = e.answered
      ? `<span class="state answered"><span class="dot"></span>answered</span>`
      : `<span class="state awaiting"><span class="dot"></span>awaiting you</span>`;
    const preview = e.text.length > 60 ? e.text.slice(0, 60) + "…" : e.text;
    const replyBtn = e.answered
      ? `<button type="button" class="reply-link" data-escalation="${esc(e.text)}" data-preview="${esc(preview)}" onclick="replyTo(this)">add to your answer</button>`
      : `<button type="button" class="reply-link" data-escalation="${esc(e.text)}" data-preview="${esc(preview)}" onclick="replyTo(this)">reply</button>`;
    parts.push(`<div class="msg crew ${e.answered ? "is-answered" : "is-awaiting"}" id="esc-${i + 1}">
      <div class="meta"><span class="tag-crew">crew — escalation ${i + 1}</span>${state}${replyBtn}</div>
      <div class="bubble">${mdLite(codeifyPaths(e.text))}</div>
    </div>`);
    for (const a of e.answers) {
      parts.push(youBubble(a.text, a.when, "", e.evidenceFile || null));
    }
    if (e.answered && !e.answers.length && e.evidenceFile) {
      // the ledger says this was answered, but in freeform prose the reader cannot
      // pin down verbatim — the console admits the limit instead of inventing structure
      parts.push(`<div class="msg you freeform">
        <div class="meta"><span>answered in freeform prose — read it in runs/${esc(e.evidenceFile)}</span></div>
      </div>`);
    }
  });

  if (!parts.length) {
    return `<div class="chat-empty">
      <p><strong>The conversation has not started yet.</strong></p>
      <p>${digest
        ? "The latest morning report raised no escalations — nothing is waiting on you. Steer tonight's shift with the composer below."
        : "Write a direction below and the crew reads it when tonight's shift scans the ledger. Its questions land here in the morning report."}</p>
    </div>`;
  }
  return parts.join("\n");
}

function renderTriage(escalations: Escalation[]): string {
  // the queue: what is waiting, before you read a word. every row is the same
  // escalation the timeline carries — clicking it scrolls the dispatch into view.
  const awaiting = escalations.filter((e) => !e.answered).length;
  const total = escalations.length;
  const answeredCount = total - awaiting;
  const pct = total ? Math.round((answeredCount / total) * 100) : 0;
  const items = escalations.map((e, i) => {
    const preview = e.text.length > 58 ? e.text.slice(0, 58).replace(/\s+\S*$/, "") + "…" : e.text;
    const state = e.answered
      ? `<span class="triage-state t-answered"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>answered</span>`
      : `<span class="triage-state t-awaiting"><span class="dot"></span>awaiting</span>`;
    return `<li><button type="button" class="triage-item ${e.answered ? "is-answered" : "is-awaiting"}" onclick="focusEsc('esc-${i + 1}', this)">
      <span class="triage-idx">${i + 1}</span>
      <span class="triage-body"><span class="triage-text">${esc(preview)}</span>${state}</span>
    </button></li>`;
  }).join("\n");
  return `<aside class="triage" aria-label="triage queue">
  <div class="triage-head">triage queue</div>
  <div class="triage-count"><b>${awaiting}</b><span>awaiting you</span></div>
  ${total ? `<div class="triage-bar" role="img" aria-label="${answeredCount} of ${total} answered"><i style="width:${pct}%"></i></div>` : ""}
  ${total ? `<ol class="triage-list">${items}</ol>` : `<p class="triage-empty">${"The queue is empty — the next morning report's escalations land here."}</p>`}
</aside>`;
}

export function renderChatSection(
  directions: DirectionFile[],
  escalations: Escalation[],
  digest: MorningDigest | null,
): string {
  const awaitingCount = escalations.filter((e) => !e.answered).length;
  const answeredCount = escalations.length - awaitingCount;
  const summary = escalations.length
    ? `${escalations.length} escalation${escalations.length === 1 ? "" : "s"} from the morning report${awaitingCount ? ` · ${awaitingCount} awaiting you` : " · all answered"}`
    : digest ? "the morning report raised no escalations" : "the first morning report lands after tonight's shift";
  const filters = escalations.length
    ? `<div class="chat-filters" role="group" aria-label="filter the conversation">
      <button type="button" class="cfilter on" onclick="filterChat(this, 'all')">All ${escalations.length}</button>
      <button type="button" class="cfilter" onclick="filterChat(this, 'awaiting')">Awaiting ${awaitingCount}</button>
      <button type="button" class="cfilter" onclick="filterChat(this, 'answered')">Answered ${answeredCount}</button>
    </div>`
    : "";
  const targets = escalations.length
    ? `<div class="composer-targets" role="group" aria-label="what this message steers"><span class="ctarget-label">to</span><button type="button" class="ctarget on" id="ctarget-direction" onclick="cancelReply()">general direction</button>${escalations.map((e, i) => {
      const preview = e.text.length > 60 ? e.text.slice(0, 60) + "…" : e.text;
      return `<button type="button" class="ctarget" data-escalation="${esc(e.text)}" data-preview="${esc(preview)}" onclick="replyTo(this)">#${i + 1}</button>`;
    }).join("")}</div>`
    : "";
  return `<section class="chatframe" aria-label="conversation with the crew">
  <div class="chat-layout">
    ${renderTriage(escalations)}
    <div class="chat-main">
      <header class="chat-head">
        <div class="chat-head-text">
          <div class="chat-head-title">the night shift</div>
          <div class="chat-head-sub">${esc(summary)} — every word lands in the public ledger</div>
        </div>
        ${filters}
      </header>
      <div class="chat-scroll">
        ${renderTimeline(directions, escalations, digest)}
      </div>
      <form class="composer" id="chat-composer" onsubmit="void sendChat(this); return false;">
        <input type="hidden" name="escalation" value="">
        <div class="reply-chip" id="reply-chip" hidden>
          <span id="reply-chip-text"></span>
          <button type="button" class="reply-cancel" onclick="cancelReply()" aria-label="cancel reply">✕</button>
        </div>
        ${targets}
        <div class="composer-row">
          <textarea name="message" rows="2" placeholder="a direction for the crew tonight — your own words, into the public ledger" required></textarea>
          <button type="submit" class="send">send</button>
        </div>
        <div class="composer-hint"><span id="composer-mode">steering the crew — committed to runs/operator-direction</span><span class="status-flash" role="status"></span></div>
      </form>
    </div>
  </div>
</section>`;
}
// section-owned styles — the shell concatenates them into the page.
export const CHAT_CSS = `
/* ---------- chat ---------- */
/* the frame fills the viewport below the topbar: even three messages read as a
   conversation surface, not bubbles floating in a void. the composer sits at the
   frame's bottom edge — and stays pinned to the viewport when the timeline grows. */
.chatframe { display:flex; flex-direction:column; min-height:calc(100dvh - 155px); }
.chat-head {
  padding:2px 4px 14px;
  border-bottom:1px solid var(--line);
  margin-bottom:14px;
}
.chat-head-title { font:600 13px/1.3 var(--mono); letter-spacing:0.1em; text-transform:uppercase; color:var(--text); }
.chat-head-title::before { content:"▸ "; color:var(--dim); }
.chat-head-sub { font-size:12.5px; color:var(--muted); margin-top:5px; }
.chat-scroll { flex:1; padding:10px 2px 20px; display:flex; flex-direction:column; gap:20px; }

.msg { display:flex; flex-direction:column; max-width:min(78%, 620px); }
.msg + .msg { margin-top:0; }
.msg.crew + .msg.crew, .msg.you + .msg.you { margin-top:-9px; }
.msg.crew + .msg.crew .bubble { border-top-left-radius:9px; }
.msg.you + .msg.you .bubble { border-top-right-radius:9px; }
.msg.crew { align-self:flex-start; margin-right:auto; }
.msg.you { align-self:flex-end; margin-left:auto; align-items:flex-end; }

.msg .bubble {
  padding:13px 17px;
  font-size:14px; line-height:1.62;
  overflow-wrap:anywhere;
  box-shadow:0 1px 2px rgb(0 0 0 / 30%), inset 0 1px 0 rgb(230 240 235 / 4%);
}
.msg .bubble p { margin:0 0 8px; } .msg .bubble p:last-child { margin:0; }
.msg .bubble code {
  font-family:var(--mono); font-size:0.86em;
  background:rgb(95 211 147 / 8%);
  border:1px solid rgb(95 211 147 / 16%);
  border-radius:4px; padding:1px 5px;
  color:color-mix(in srgb, var(--accent) 72%, var(--text));
  overflow-wrap:anywhere;
}
.msg.crew .bubble {
  background:#141d28;
  border:1px solid var(--line-strong);
  border-left:2px solid color-mix(in srgb, var(--accent) 78%, transparent);
  border-radius:12px 12px 12px 4px;
  color:var(--text);
}
.msg.you .bubble {
  background:color-mix(in srgb, var(--accent) 16%, var(--surface-2));
  border:1px solid color-mix(in srgb, var(--accent) 34%, transparent);
  border-radius:12px 12px 4px 12px;
  color:var(--text);
}

.msg .meta {
  display:flex; align-items:center; gap:12px; flex-wrap:wrap;
  margin-top:6px; padding:0 4px;
  font-family:var(--mono); font-size:11px; letter-spacing:0.01em;
  color:var(--muted);
  font-variant-numeric:tabular-nums;
}
.msg.you .meta { justify-content:flex-end; }
.msg.crew.is-answered .bubble { opacity:0.58; border-left-color:color-mix(in srgb, var(--accent) 30%, transparent); }
.msg.crew.is-answered .meta { opacity:0.75; }
.msg.crew .bubble { transition:opacity 200ms ease-out; }
.msg.crew.is-answered:hover .bubble { opacity:0.9; }
.msg.you.freeform { align-self:flex-start; margin-left:0; align-items:flex-start; }
.msg.you.freeform .meta { justify-content:flex-start; font-style:italic; }
.tag-crew {
  color:color-mix(in srgb, var(--accent) 78%, var(--muted));
  text-transform:uppercase; letter-spacing:0.07em; font-size:10px;
}
.tag-direction {
  color:var(--accent); text-transform:uppercase; letter-spacing:0.09em; font-size:9.5px;
  border:1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  padding:1px 6px; border-radius:99px;
}
.meta-evidence { overflow-wrap:anywhere; }

.state { display:inline-flex; align-items:center; gap:5px; }
.state .dot { width:5px; height:5px; border-radius:50%; flex:none; }
.state.awaiting {
  color:var(--amber); background:var(--amber-soft);
  border:1px solid color-mix(in srgb, var(--amber) 32%, transparent);
  padding:1px 8px; border-radius:99px; font-size:10px; letter-spacing:0.03em;
}
.state.awaiting .dot { background:var(--amber); }
.state.answered { color:var(--accent); } .state.answered .dot { background:var(--accent); }

.reply-link {
  appearance:none; background:none; cursor:pointer;
  padding:1px 7px; margin:0 0 0 2px;
  font:inherit; font-size:10px; letter-spacing:0.04em;
  color:color-mix(in srgb, var(--accent) 82%, var(--muted));
  border:1px solid color-mix(in srgb, var(--accent) 20%, transparent);
  border-radius:99px;
  transition:color 150ms ease-out, background 150ms ease-out, border-color 150ms ease-out;
}
.reply-link:hover { color:var(--accent); background:color-mix(in srgb, var(--accent) 8%, transparent); border-color:color-mix(in srgb, var(--accent) 38%, transparent); }
.reply-link:focus-visible { outline:2px solid color-mix(in srgb, var(--accent) 65%, transparent); outline-offset:2px; border-radius:2px; }

.chat-empty {
  padding:34px 8px; text-align:center; color:var(--muted);
  font-size:14px; line-height:1.7; max-width:520px; margin:0 auto;
}
.chat-empty strong { color:var(--text); font-weight:600; }

/* ---------- composer: sticky at the viewport bottom while chatting ---------- */
.composer {
  position:sticky; bottom:0; z-index:6;
  margin:auto -6px -30px; padding:12px 6px 14px;
  background:color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px);
  border-top:1px solid var(--line-strong);
}
.composer-row { display:flex; gap:10px; align-items:flex-end; }
.composer textarea {
  flex:1; resize:vertical; min-height:46px; max-height:180px;
  background:var(--surface-3);
  border:1px solid color-mix(in srgb, var(--line-strong) 130%, transparent);
  box-shadow:inset 0 1px 0 rgb(230 240 235 / 3%);
  border-radius:6px;
  color:var(--text);
  font:inherit; font-size:14px; line-height:1.5;
  padding:11px 13px;
  transition:border-color 150ms ease-out, box-shadow 150ms ease-out;
}
.composer textarea::placeholder { color:var(--dim); }
.composer textarea:focus {
  outline:none;
  border-color:color-mix(in srgb, var(--accent) 45%, transparent);
  box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 13%, transparent);
}
.composer .send {
  appearance:none; border:none; cursor:pointer;
  background:var(--accent); color:#08120a;
  font:inherit; font-weight:650; font-size:13.5px;
  padding:12px 22px; border-radius:7px;
  transition:transform 150ms ease-out, filter 150ms ease-out;
}
.composer .send:hover { filter:brightness(1.08); }
.composer .send:active { transform:scale(0.97); }
.composer .send:disabled { opacity:0.55; cursor:default; filter:none; transform:none; }
.composer .send:focus-visible { outline:2px solid color-mix(in srgb, var(--accent) 70%, transparent); outline-offset:2px; }

.composer-hint {
  display:flex; justify-content:space-between; gap:12px;
  margin-top:7px; padding:0 4px;
  font-family:var(--mono); font-size:10.5px; color:var(--dim);
}
.composer-hint .status-flash { color:var(--accent); }

.reply-chip {
  display:inline-flex; align-items:center; gap:9px;
  margin-bottom:9px; padding:5px 6px 5px 11px;
  background:color-mix(in srgb, var(--accent) 10%, var(--surface-2));
  border:1px solid color-mix(in srgb, var(--accent) 24%, transparent);
  border-radius:9px;
  font-family:var(--mono); font-size:11px; color:var(--text);
  max-width:100%;
}
.reply-chip span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.reply-cancel {
  appearance:none; border:none; cursor:pointer;
  background:rgb(175 195 226 / 10%); color:var(--muted);
  width:20px; height:20px; border-radius:6px;
  font-size:10px; line-height:1;
  display:inline-flex; align-items:center; justify-content:center;
}
.reply-cancel:hover { color:var(--text); background:rgb(175 195 226 / 18%); }


/* ============================================================
   THE WATCH FLOOR — redesign: dispatches, not bubbles.
   crew escalations là công điện từ ca đêm, không phải tin nhắn.
   ============================================================ */

/* crew dispatch: full-width document, hard rail, no bubble tail */
.msg.crew { max-width:100%; width:100%; }
.msg.crew .bubble {
  border-radius:4px 10px 10px 4px;
  border:1px solid var(--line-strong);
  border-left:3px solid color-mix(in srgb, var(--accent) 80%, transparent);
  background:linear-gradient(180deg, #17212d 0%, #141d28 100%);
  padding:16px 20px 15px;
  font-size:14.5px;
  box-shadow:0 2px 8px rgb(0 0 0 / 32%), inset 0 1px 0 rgb(230 240 235 / 4%);
}
/* awaiting dispatches burn slightly brighter — the rail glows amber instead */
.msg.crew.is-awaiting .bubble {
  border-left-color:color-mix(in srgb, var(--amber) 85%, transparent);
}
.msg.crew.is-answered .bubble { opacity:0.52; }
.msg.crew .meta {
  margin-bottom:6px;
  padding:0 2px;
}
/* crew tag thành dispatch header — đậm hơn, như tem công điện */
.msg.crew .tag-crew {
  font-size:10.5px;
  letter-spacing:0.12em;
  color:color-mix(in srgb, var(--accent) 88%, var(--text));
}
.msg.crew.is-awaiting .tag-crew {
  color:color-mix(in srgb, var(--amber) 88%, var(--text));
}

/* operator voice: compact annotation, lùi vào trong — không cạnh tranh với dispatch */
.msg.you { max-width:min(64%, 520px); }
.msg.you .bubble {
  border-radius:10px 10px 4px 10px;
  font-size:13.5px;
  padding:10px 14px;
}

/* composer như bàn phím trực: rail trái phosphor mỏng */
.composer textarea {
  border-left:2px solid color-mix(in srgb, var(--accent) 45%, transparent);
}


/* ============================================================
   TRIAGE FLOOR — two-pane: queue trái, conversation phải.
   học từ reference: queue nói trước những gì đang chờ.
   ============================================================ */
.chatframe { min-height:calc(100dvh - 155px); }
.chat-layout { display:flex; gap:20px; align-items:flex-start; flex:1; }
.chat-main { flex:1; min-width:0; display:flex; flex-direction:column; min-height:calc(100dvh - 155px); }

/* ---------- triage queue ---------- */
.triage {
  flex:none; width:230px;
  position:sticky; top:0;
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:12px;
  padding:16px 14px 12px;
  box-shadow:var(--card-shadow);
}
.triage-head {
  font:600 9.5px/1 var(--mono); letter-spacing:0.15em; text-transform:uppercase;
  color:var(--dim); margin-bottom:12px;
}
.triage-count { display:flex; align-items:baseline; gap:8px; margin-bottom:10px; }
.triage-count b {
  font:300 34px/1 var(--mono); letter-spacing:-0.02em;
  color:var(--amber); font-variant-numeric:tabular-nums;
}
.triage-count span { font:500 11px/1.2 var(--mono); color:var(--muted); }
.triage-bar {
  height:4px; border-radius:2px; overflow:hidden;
  background:rgb(175 195 226 / 10%);
  margin-bottom:14px;
}
.triage-bar i {
  display:block; height:100%;
  background:var(--accent); border-radius:2px;
}
.triage-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:3px; }
.triage-item {
  appearance:none; border:none; background:none; cursor:pointer;
  display:flex; gap:10px; align-items:flex-start;
  width:100%; text-align:left;
  padding:8px 8px; border-radius:8px;
  transition:background 120ms ease-out;
}
.triage-item:hover { background:rgb(175 195 226 / 6%); }
.triage-item.focused { background:color-mix(in srgb, var(--accent) 9%, transparent); }
.triage-idx {
  flex:none; width:20px; height:20px;
  display:inline-flex; align-items:center; justify-content:center;
  font:600 10.5px/1 var(--mono); font-variant-numeric:tabular-nums;
  color:var(--muted);
  background:rgb(175 195 226 / 8%);
  border-radius:6px;
  margin-top:1px;
}
.triage-item.is-awaiting .triage-idx { color:var(--amber); background:var(--amber-soft); }
.triage-body { flex:1; min-width:0; display:flex; flex-direction:column; gap:4px; }
.triage-text {
  font-size:12px; line-height:1.45; color:var(--text);
  overflow-wrap:anywhere;
}
.triage-item.is-answered .triage-text { color:var(--muted); }
.triage-state {
  display:inline-flex; align-items:center; gap:5px;
  font:500 9.5px/1 var(--mono); letter-spacing:0.04em; text-transform:uppercase;
}
.triage-state .dot { width:5px; height:5px; border-radius:50%; background:var(--amber); }
.triage-state.t-awaiting { color:var(--amber); }
.triage-state.t-answered { color:var(--accent); }
.triage-state svg { width:11px; height:11px; }
.triage-empty { font-size:12px; color:var(--dim); line-height:1.6; margin:4px 2px; }

/* ---------- chat head with filters ---------- */
.chat-head { display:flex; align-items:flex-end; justify-content:space-between; gap:14px; flex-wrap:wrap; }
.chat-filters { display:inline-flex; gap:2px; background:var(--surface); border:1px solid var(--line); border-radius:8px; padding:2px; }
.cfilter {
  appearance:none; border:none; background:none; cursor:pointer;
  font:550 11px/1 var(--sans); color:var(--muted);
  padding:6px 11px; border-radius:6px;
  transition:background 120ms ease-out, color 120ms ease-out;
  font-variant-numeric:tabular-nums;
}
.cfilter:hover { color:var(--text); }
.cfilter.on { background:var(--surface-3); color:var(--text); box-shadow:inset 0 1px 0 rgb(230 240 235 / 4%); }

/* filtering: hide non-matching dispatches */
.chatframe[data-filter="awaiting"] .msg.crew.is-answered,
.chatframe[data-filter="awaiting"] .msg.you,
.chatframe[data-filter="answered"] .msg.crew.is-awaiting { display:none; }

/* focused escalation flash */
.msg.crew.focus-flash .bubble {
  outline:2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset:2px;
  transition:outline-color 1600ms ease-out;
}

/* ---------- composer target pills ---------- */
.composer-targets {
  display:flex; align-items:center; gap:6px; flex-wrap:wrap;
  margin-bottom:9px; padding:0 2px;
}
.ctarget-label {
  font:600 9.5px/1 var(--mono); letter-spacing:0.12em; text-transform:uppercase;
  color:var(--dim); margin-right:2px;
}
.ctarget {
  appearance:none; cursor:pointer;
  font:550 11px/1 var(--mono); font-variant-numeric:tabular-nums;
  color:var(--muted);
  background:rgb(175 195 226 / 7%);
  border:1px solid var(--line);
  padding:5px 10px; border-radius:99px;
  transition:color 120ms ease-out, border-color 120ms ease-out, background 120ms ease-out;
}
.ctarget:hover { color:var(--text); border-color:var(--line-strong); }
.ctarget.on {
  color:var(--accent);
  background:color-mix(in srgb, var(--accent) 11%, transparent);
  border-color:color-mix(in srgb, var(--accent) 38%, transparent);
}

@media (max-width: 940px) {
  .chat-layout { flex-direction:column; }
  .triage { width:100%; position:static; }
  .triage-list { flex-direction:row; overflow-x:auto; gap:8px; padding-bottom:4px; }
  .triage-item { width:200px; flex:none; }
  .chat-main { min-height:0; width:100%; }
}

@media (max-width:720px) {
  .msg { max-width:86%; }
  .composer { margin-inline:-2px; padding-inline:2px; }
}
`;
