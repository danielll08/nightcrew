import { describe, it } from "node:test";
import { match, doesNotMatch, ok } from "node:assert/strict";
import { renderChatSection } from "./console-chat.ts";
import type { MorningDigest } from "./console-shared.ts";

const digest: MorningDigest = {
  date: "2026-12-20",
  path: "runs/morning-report-2026-12-20.md",
  elapsedHours: "1",
  cycles: "1",
  happened: "",
  needsAttention: [],
  stats: [],
};

describe("renderChatSection", () => {
  it("keeps the direction form wired and labels its textarea", () => {
    const html = renderChatSection([], [], null);
    match(html, /onsubmit="void sendDirection\(this\); return false;"/);
    match(html, /<label for="crew-direction">/);
    match(html, /<textarea id="crew-direction" name="direction"[^>]* required>/);
    match(html, /<button type="submit">Commit direction<\/button>/);
  });

  it("keeps waiting replies open and answered replies available behind the toggle", () => {
    const html = renderChatSection([], [
      { text: 'Keep the "night" limit?', answered: false, answers: [] },
      {
        text: "Which files should the crew review?",
        answered: true,
        evidenceFile: "human-response-2026-12-20.md",
        answers: [{ when: "07:00", text: "Start with \x60ops/event-stream.ts\x60." }],
      },
    ], digest);
    match(html, /class="open-tag">awaiting you/);
    match(html, /<details open class="replybox">\s*<summary id="reply-label-0">Answer this escalation/);
    match(html, /onsubmit="void sendAnswer\(this\); return false;"/);
    match(html, /name="escalation" value="Keep the &quot;night&quot; limit\?"/);
    match(html, /name="answer" aria-labelledby="reply-label-0"/);
    match(html, /class="answered-tag">Answered/);
    match(html, /class="msg crew">[\s\S]*Which files[\s\S]*class="msg you">[\s\S]*Start with <code>ops\/event-stream.ts<\/code>/);
    match(html, /evidence: runs\/human-response-2026-12-20\.md/);
    match(html, /<details class="replybox">\s*<summary id="reply-label-1">Add to your answer/);
  });

  it("distinguishes a missing report from a report with no escalations", () => {
    const missing = renderChatSection([], [], null);
    const quiet = renderChatSection([], [], digest);
    match(missing, /Waiting for a morning report/);
    match(quiet, /No escalations in the latest report/);
    doesNotMatch(quiet, /class="replybox"/);
  });

  it("shows saved directions in chronological order with escaped evidence and text", () => {
    const html = renderChatSection([
      { file: "today<&.md", entries: [{ when: "2026-12-20 07:00", text: "Today <script>." }] },
      { file: "yesterday.md", entries: [{ when: "2026-12-19 07:00", text: "Yesterday." }] },
    ], [], null);
    match(html, /Yesterday\.[\s\S]*Today &lt;script&gt;\./);
    match(html, /evidence: runs\/today&lt;&amp;\.md/);
    ok(!html.includes("<script>"));
  });
});
