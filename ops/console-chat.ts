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
    const replyIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 17l-5-5 5-5"/><path d="M4 12h9a7 7 0 0 1 7 7v1"/></svg>`;
    const replyBtn = e.answered
      ? `<button type="button" class="reply-link" data-escalation="${esc(e.text)}" data-preview="${esc(preview)}" onclick="replyTo(this)">${replyIcon}add to your answer</button>`
      : `<button type="button" class="reply-link" data-escalation="${esc(e.text)}" data-preview="${esc(preview)}" onclick="replyTo(this)">${replyIcon}reply</button>`;
    parts.push(`<div class="msg crew ${e.answered ? "is-answered" : "is-awaiting"}" id="esc-${i + 1}">
      <div class="bubble"><div class="meta"><span class="tag-crew">crew — escalation ${i + 1}</span>${state}${replyBtn}</div>${mdLite(codeifyPaths(e.text))}</div>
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

export function renderChatSection(
  directions: DirectionFile[],
  escalations: Escalation[],
  digest: MorningDigest | null,
): string {
  const awaitingCount = escalations.filter((e) => !e.answered).length;
  const summary = escalations.length
    ? `${escalations.length} escalation${escalations.length === 1 ? "" : "s"} from the morning report${awaitingCount ? ` · ${awaitingCount} awaiting you` : " · all answered"}`
    : digest ? "the morning report raised no escalations" : "the first morning report lands after tonight's shift";
  return `<section class="chatframe" aria-label="conversation with the crew">
  <header class="chat-head">
    <div class="chat-head-title">the night shift</div>
    <div class="chat-head-sub">${esc(summary)} — every word lands in the public ledger</div>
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
    <div class="composer-row">
      <textarea name="message" rows="2" placeholder="a direction for the crew tonight — your own words, into the public ledger" required></textarea>
      <button type="submit" class="send">send</button>
    </div>
    <div class="composer-hint"><span id="composer-mode">steering the crew — committed to runs/operator-direction</span><span class="status-flash" role="status"></span></div>
  </form>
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
  appearance:none; cursor:pointer;
  display:inline-flex; align-items:center; gap:5px;
  padding:4px 10px 4px 8px; margin:0;
  font:550 11px/1.3 var(--sans); letter-spacing:0.005em;
  color:color-mix(in srgb, var(--accent) 75%, var(--muted));
  background:color-mix(in srgb, var(--accent) 6%, transparent);
  border:1px solid color-mix(in srgb, var(--accent) 16%, transparent);
  border-radius:7px;
  transition:color 130ms ease-out, background 130ms ease-out, border-color 130ms ease-out;
}
.reply-link svg { width:12px; height:12px; flex:none; opacity:0.85; }
.reply-link:hover {
  color:var(--accent);
  background:color-mix(in srgb, var(--accent) 13%, transparent);
  border-color:color-mix(in srgb, var(--accent) 38%, transparent);
}
.reply-link:hover svg { opacity:1; }
.reply-link:focus-visible { outline:2px solid color-mix(in srgb, var(--accent) 65%, transparent); outline-offset:2px; }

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
   DISPATCH CARDS — một thẻ liền mạch: header công điện + thân.
   crew bên trái, operator bên phải — cuộc trò chuyện hai phía.
   ============================================================ */

.msg.crew { max-width:min(64%, 600px); }
.msg.crew .bubble {
  position:relative;
  border-radius:12px 12px 12px 5px;
  border:1px solid color-mix(in srgb, var(--line-strong) 115%, transparent);
  background:linear-gradient(175deg, #1a2433 0%, #151e2b 55%, #131c27 100%);
  padding:0 16px 13px 19px;
  overflow:hidden;
  box-shadow:
    0 3px 12px rgb(0 0 0 / 38%),
    0 1px 3px rgb(0 0 0 / 30%),
    inset 0 1px 0 rgb(230 240 235 / 5%);
}
/* rail trái chạy dọc cả thẻ — amber đang chờ, phosphor đã xong */
.msg.crew .bubble::before {
  content:""; position:absolute; left:0; top:0; bottom:0; width:3px;
  background:linear-gradient(180deg,
    color-mix(in srgb, var(--accent) 90%, transparent),
    color-mix(in srgb, var(--accent) 45%, transparent));
}
.msg.crew.is-awaiting .bubble::before {
  background:linear-gradient(180deg,
    color-mix(in srgb, var(--amber) 95%, transparent),
    color-mix(in srgb, var(--amber) 50%, transparent));
}
/* header công điện — nằm trong thẻ, hairline tách thân */
.msg.crew .meta {
  display:flex; align-items:center; gap:10px; flex-wrap:wrap;
  margin:0 -16px 11px -19px; padding:10px 15px 9px 19px;
  border-bottom:1px solid rgb(175 195 226 / 8%);
  background:rgb(175 195 226 / 3%);
  font-family:var(--mono); font-size:10.5px; letter-spacing:0.01em;
  color:var(--muted);
}
.msg.crew .tag-crew {
  font-size:10.5px; letter-spacing:0.12em; text-transform:uppercase;
  color:color-mix(in srgb, var(--accent) 88%, var(--text));
}
.msg.crew .meta .reply-link { margin-left:auto; }
.msg.crew.is-awaiting .tag-crew { color:color-mix(in srgb, var(--amber) 90%, var(--text)); }
.msg.crew .bubble { font-size:14px; line-height:1.6; letter-spacing:-0.006em; }

/* answered: lùi hẳn xuống, hover sáng lại */
.msg.crew.is-answered .bubble { opacity:0.5; }
.msg.crew.is-answered:hover .bubble { opacity:0.88; }
.msg.crew .bubble { transition:opacity 200ms ease-out; }

/* operator: phía bên kia — accent gradient đậm chất phosphor đêm */
.msg.you { max-width:min(64%, 600px); }
.msg.you .bubble {
  border-radius:12px 12px 5px 12px;
  background:linear-gradient(170deg,
    color-mix(in srgb, var(--accent) 22%, var(--surface-2)) 0%,
    color-mix(in srgb, var(--accent) 14%, var(--surface-2)) 100%);
  border:1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  box-shadow:
    0 2px 10px rgb(0 0 0 / 32%),
    inset 0 1px 0 rgb(160 235 190 / 8%);
  font-size:13.5px;
  padding:11px 15px;
}

/* composer: rail phosphor mỏng — bàn phím trực */
.composer textarea {
  border-left:2px solid color-mix(in srgb, var(--accent) 45%, transparent);
}

@media (max-width:720px) {
  .msg { max-width:86%; }
  .composer { margin-inline:-2px; padding-inline:2px; }
}
`;
