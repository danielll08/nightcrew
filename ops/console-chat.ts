// console-chat.ts — the human half of the loop as one continuous conversation:
// your directions steer the night, the crew's escalations report back in the morning,
// your answers close the loop — one timeline, one composer.
import type { DirectionFile } from "./operator-direction.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, mdLite } from "./console-shared.ts";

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
    parts.push(`<div class="msg crew">
      <div class="bubble">${mdLite(e.text)}</div>
      <div class="meta"><span class="tag-crew">crew — escalation ${i + 1}</span>${state}${replyBtn}</div>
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
  border-bottom:1px solid rgb(175 195 226 / 8%);
  margin-bottom:14px;
}
.chat-head-title { font-size:16.5px; font-weight:620; letter-spacing:-0.012em; color:var(--text); }
.chat-head-sub { font-size:12px; color:var(--dim); margin-top:3px; }
.chat-scroll { flex:1; padding:6px 2px 18px; display:flex; flex-direction:column; gap:16px; }

.msg { display:flex; flex-direction:column; max-width:min(72%, 560px); }
.msg + .msg { margin-top:0; }
.msg.crew + .msg.crew, .msg.you + .msg.you { margin-top:-9px; }
.msg.crew + .msg.crew .bubble { border-top-left-radius:16px; }
.msg.you + .msg.you .bubble { border-top-right-radius:16px; }
.msg.crew { align-self:flex-start; margin-right:auto; }
.msg.you { align-self:flex-end; margin-left:auto; align-items:flex-end; }

.msg .bubble {
  padding:12px 16px;
  font-size:14.5px; line-height:1.62;
  letter-spacing:0.001em;
  overflow-wrap:anywhere;
}
.msg .bubble p { margin:0 0 8px; } .msg .bubble p:last-child { margin:0; }
.msg.crew .bubble {
  background:color-mix(in srgb, var(--surface-2) 96%, white 4%);
  border:1px solid rgb(175 195 226 / 11%);
  border-radius:16px 16px 16px 5px;
  color:var(--text);
  box-shadow:0 1px 2px rgb(0 0 0 / 18%);
}
.msg.you .bubble {
  background:color-mix(in srgb, var(--accent) 13%, var(--surface-2));
  border:1px solid color-mix(in srgb, var(--accent) 22%, transparent);
  border-radius:16px 16px 5px 16px;
  color:var(--text);
}

.msg .meta {
  display:flex; align-items:center; gap:10px; flex-wrap:wrap;
  margin-top:5px; padding:0 4px;
  font-family:var(--mono); font-size:10.5px; letter-spacing:0.01em;
  color:var(--dim);
  font-variant-numeric:tabular-nums;
}
.msg.you .meta { justify-content:flex-end; }
.tag-crew { color:var(--muted); }
.tag-direction {
  color:var(--accent); text-transform:uppercase; letter-spacing:0.09em; font-size:9.5px;
  border:1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  padding:1px 6px; border-radius:99px;
}
.meta-evidence { overflow-wrap:anywhere; }

.state { display:inline-flex; align-items:center; gap:5px; }
.state .dot { width:5px; height:5px; border-radius:50%; }
.state.awaiting { color:var(--amber); } .state.awaiting .dot { background:var(--amber); }
.state.answered { color:var(--accent); } .state.answered .dot { background:var(--accent); }

.reply-link {
  appearance:none; background:none; cursor:pointer;
  padding:1px 7px; margin:0 0 0 2px;
  font:inherit; font-size:9.5px; letter-spacing:0.04em;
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
  background:color-mix(in srgb, var(--bg) 78%, transparent);
  backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px);
  border-top:1px solid rgb(175 195 226 / 9%);
}
.composer-row { display:flex; gap:10px; align-items:flex-end; }
.composer textarea {
  flex:1; resize:vertical; min-height:48px; max-height:180px;
  background:color-mix(in srgb, var(--surface-2) 97%, white 3%);
  border:1px solid rgb(175 195 226 / 16%);
  box-shadow:0 2px 10px rgb(0 0 0 / 22%), inset 0 1px 0 rgb(255 255 255 / 4%);
  border-radius:13px;
  color:var(--text);
  font:inherit; font-size:14px; line-height:1.5;
  padding:11px 14px;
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
  padding:12px 22px; border-radius:11px;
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

@media (max-width:720px) {
  .msg { max-width:86%; }
  .composer { margin-inline:-2px; padding-inline:2px; }
}
`;
