// console-chat.ts — the human half as a conversation: direction composer and the
// escalation threads, crew on the left, the operator on the right.
import type { DirectionFile } from "./operator-direction.ts";
import type { MorningDigest, Escalation } from "./console-shared.ts";
import { esc, mdLite } from "./console-shared.ts";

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



export function renderChatSection(
  directions: DirectionFile[],
  escalations: Escalation[],
  digest: MorningDigest | null,
): string {
  return `${renderDirectionCard(directions)}${renderThreads(escalations, digest)}`;
}

// section-owned styles — the shell concatenates them into the page.
export const CHAT_CSS = `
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
`;
