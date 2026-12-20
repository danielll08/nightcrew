// console-chat.ts — the human half of the loop: direction and escalation threads.
import type { DirectionFile } from "./operator-direction.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, mdLite } from "./console-shared.ts";

function renderDirectionCard(directions: DirectionFile[]): string {
  const dirBubbles = directions
    .flatMap((f) => f.entries.map((e) => ({ ...e, file: f.file })))
    .sort((a, b) => a.when.localeCompare(b.when))
    .map((d) => `
      <div class="msg you">
        <div class="who">You <span class="chat-time">${esc(d.when)}</span></div>
        <p>${mdLite(d.text)}</p>
        <div class="evidence-line">evidence: runs/${esc(d.file)}</div>
      </div>`)
    .join("");

  return `<section class="card composer" aria-labelledby="direction-title">
  <h2 id="direction-title"><label for="crew-direction">Set direction for the crew</label></h2>
  <p class="sub" id="direction-help">Tell the night shift what to prioritize. The crew’s scan reads recent directions from the last two days, and triage chooses the work.</p>
  <form onsubmit="void sendDirection(this); return false;">
    <textarea id="crew-direction" name="direction" aria-describedby="direction-help direction-ledger" placeholder="For example, focus on the remaining regex debt." required></textarea>
    <div class="chat-form-foot">
      <span id="direction-ledger">Saved to the public operator direction ledger.</span>
      <button type="submit">Commit direction</button>
    </div>
    <div class="status-flash" role="status"></div>
  </form>
  ${dirBubbles ? `<div class="direction-history">
    <h3>Recent directions</h3>
    <div class="thread">${dirBubbles}</div>
  </div>` : ""}
</section>`;
}

function renderThreads(escalations: Escalation[], digest: MorningDigest | null): string {
  if (!escalations.length) {
    return `<div class="card empty chat-empty">
      <strong>${digest ? "No escalations in the latest report" : "Waiting for a morning report"}</strong>
      <p>${digest ? "If a future report asks for your input, you can answer here." : "Crew requests will appear here after the first morning report."}</p>
    </div>`;
  }

  return escalations
    .map((e, i) => {
      const state = e.answered
        ? '<span class="answered-tag">Answered</span>'
        : '<span class="open-tag">awaiting you</span>';
      const answers = e.answers
        .map((a) => `<div class="msg you">
          <div class="who">You <span class="chat-time">${esc(a.when)}</span></div>
          <p>${mdLite(a.text)}</p>
        </div>`)
        .join("");

      return `<article class="card chat-escalation" aria-labelledby="escalation-title-${i}">
      <header class="escalation-head">
        <h3 id="escalation-title-${i}">crew — escalation ${i + 1}</h3>
        ${state}
      </header>
      <div class="thread">
        <div class="msg crew">
          <p>${mdLite(e.text)}</p>
        </div>
        ${answers}
      </div>
      ${e.evidenceFile ? `<div class="evidence-line">evidence: runs/${esc(e.evidenceFile)}</div>` : ""}
      <details${e.answered ? "" : " open"} class="replybox">
        <summary id="reply-label-${i}">${e.answered ? "Add to your answer" : "Answer this escalation"}</summary>
        <form onsubmit="void sendAnswer(this); return false;">
          <input type="hidden" name="escalation" value="${esc(e.text)}">
          <textarea name="answer" aria-labelledby="reply-label-${i}" aria-describedby="reply-ledger-${i}" placeholder="Write your answer…" required></textarea>
          <div class="chat-form-foot">
            <span id="reply-ledger-${i}">Saved verbatim to the public human response ledger.</span>
            <button type="submit">Commit answer</button>
          </div>
          <div class="status-flash" role="status"></div>
        </form>
      </details>
    </article>`;
    })
    .join("");
}

export function renderChatSection(
  directions: DirectionFile[],
  escalations: Escalation[],
  digest: MorningDigest | null,
): string {
  return `${renderDirectionCard(directions)}
<section class="chat-escalations" aria-labelledby="chat-escalations-title">
  <h2 id="chat-escalations-title">Escalations</h2>
  ${renderThreads(escalations, digest)}
</section>`;
}

export const CHAT_CSS = `
/* ---------- chat ---------- */
#view-chat .composer {
  padding:clamp(18px, 3vw, 32px);
  margin-bottom:30px;
}
#view-chat .composer h2 {
  font-size:clamp(22px, 2.2vw, 29px);
  margin:0 0 7px;
}
#view-chat .composer .sub {
  font-size:14px;
  max-width:62ch;
  margin:0 0 20px;
}
#view-chat form textarea {
  display:block;
  min-height:100px;
  border:1px solid color-mix(in srgb, var(--muted) 60%, var(--surface));
  background:var(--bg);
  color:var(--text);
  caret-color:var(--accent);
  font-size:16px;
  padding:13px 15px;
  transition:border-color 180ms ease-out;
}
#view-chat .composer textarea { min-height:130px; }
#view-chat textarea::placeholder { color:var(--muted); }
#view-chat form textarea:focus {
  border-color:var(--accent);
  outline:2px solid var(--accent);
  outline-offset:2px;
  box-shadow:none;
}
#view-chat :is(button, summary):focus-visible {
  outline:2px solid var(--accent);
  outline-offset:3px;
}
.chat-form-foot {
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:10px 20px;
  margin-top:12px;
  color:var(--muted);
  font-size:12px;
}
#view-chat .chat-form-foot button {
  flex:none;
  min-height:44px;
  margin:0;
  box-shadow:none;
}
#view-chat .replybox button {
  background:var(--surface-2);
  color:var(--accent);
  border:1px solid color-mix(in srgb, var(--accent) 40%, var(--surface));
}
#view-chat .replybox button:hover:enabled { background:var(--surface-3); }
#view-chat .status-flash:empty { margin:0; min-height:0; }
#view-chat .status-flash:not(:empty) { color:var(--text); }
.direction-history {
  margin-top:24px;
  padding-top:18px;
  border-top:1px solid var(--surface-3);
}
.direction-history h3 {
  color:var(--muted);
  font-size:13px;
  font-weight:600;
  margin:0 0 12px;
}
.chat-escalations > h2 {
  font-size:20px;
  font-weight:650;
  letter-spacing:-0.02em;
  margin:0 0 12px;
}
#view-chat .chat-escalation { margin-bottom:15px; }
.escalation-head {
  display:flex;
  align-items:baseline;
  justify-content:space-between;
  flex-wrap:wrap;
  gap:6px 14px;
  margin-bottom:13px;
}
.escalation-head h3 {
  margin:0;
  font-size:14px;
  font-weight:650;
  text-transform:capitalize;
}
.open-tag, .answered-tag {
  display:inline-flex;
  align-items:center;
  gap:7px;
  font-size:12px;
  font-weight:600;
}
.open-tag { color:var(--amber); text-transform:capitalize; }
.answered-tag { color:var(--accent); }
.open-tag::before, .answered-tag::before {
  content:"";
  width:6px;
  height:6px;
  border-radius:50%;
  background:currentColor;
}
#view-chat .thread {
  display:flex;
  flex-direction:column;
  gap:14px;
  min-width:0;
}
#view-chat .msg {
  max-width:min(88%, 68ch);
  min-width:0;
  border-radius:15px;
  padding:13px 16px;
  color:var(--text);
  font-size:15px;
  line-height:1.65;
  overflow-wrap:anywhere;
}
#view-chat .msg p { margin:0; }
#view-chat .msg p + p { margin-top:0.7em; }
#view-chat .msg.crew {
  align-self:flex-start;
  background:var(--surface-2);
  border-bottom-left-radius:4px;
}
#view-chat .msg.you {
  align-self:flex-end;
  background:var(--accent-soft);
  border-bottom-right-radius:4px;
}
.msg .who {
  display:flex;
  align-items:baseline;
  justify-content:flex-end;
  flex-wrap:wrap;
  gap:0 9px;
  margin-bottom:4px;
  color:var(--accent);
  font-size:12px;
  font-weight:650;
}
.chat-time, #view-chat .evidence-line, #view-chat .msg code {
  font-family:var(--mono);
  font-variant-numeric:tabular-nums;
  font-size:0.8em;
}
.msg .chat-time { color:var(--muted); font-size:11px; font-weight:400; }
#view-chat .evidence-line {
  color:var(--muted);
  font-size:11px;
  margin-top:8px;
  overflow-wrap:anywhere;
}
#view-chat .replybox {
  border-top:1px solid var(--surface-3);
  margin-top:16px;
}
#view-chat .replybox summary {
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12px;
  min-height:44px;
  padding:8px 2px;
  margin:0;
  color:var(--text);
  font-size:13px;
  font-weight:620;
  list-style:none;
}
#view-chat .replybox summary::-webkit-details-marker { display:none; }
#view-chat .replybox summary::after {
  content:"";
  box-sizing:border-box;
  flex:none;
  width:7px;
  height:7px;
  margin-right:4px;
  border-right:1px solid currentColor;
  border-bottom:1px solid currentColor;
  transform:rotate(45deg);
}
#view-chat .replybox[open] summary::after { transform:rotate(225deg); }
#view-chat .replybox summary:hover { color:var(--accent); }
#view-chat .chat-empty {
  padding:20px 24px;
  text-align:left;
  line-height:1.6;
}
.chat-empty strong { color:var(--text); }
.chat-empty p { margin:3px 0 0; }

@media (max-width:520px) {
  #view-chat .msg { max-width:94%; padding:12px 13px; }
  .chat-form-foot { align-items:stretch; flex-direction:column; }
}
@media (prefers-reduced-motion:reduce) {
  #view-chat :is(textarea, button, summary) { transition:none; }
}
`;
