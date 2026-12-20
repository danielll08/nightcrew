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

const escalationAwaiting = { text: 'Keep the "night" limit?', answered: false, answers: [] as Array<{ when: string; text: string }> };
const escalationAnswered = {
  text: "Which files should the crew review?",
  answered: true,
  answers: [{ when: "2026-12-19 08:12", text: "These belong to the crew." }],
  evidenceFile: "human-response-2026-12-19.md",
};

describe("renderChatSection — one frame, one composer", () => {
  it("is a single conversation frame with one sticky composer", () => {
    const html = renderChatSection([], [], null);
    match(html, /<section class="chatframe"/);
    match(html, /<form class="composer" id="chat-composer" onsubmit="void sendChat\(this\); return false;">/);
    // exactly one composer for the whole conversation — no per-thread forms
    const forms = html.match(/<form/g) || [];
    ok(forms.length === 1, `expected exactly one form, got ${forms.length}`);
  });

  it("posts direction mode through the direction endpoint contract", () => {
    const html = renderChatSection([], [], null);
    // hidden escalation empty means the composer is in direction mode
    match(html, /<input type="hidden" name="escalation" value="">/);
    match(html, /<textarea name="message"[^>]*required>/);
    match(html, /steering the crew — committed to runs\/operator-direction/);
  });

  it("carries reply-to mechanics: escalation text bound on reply buttons, verbatim", () => {
    const html = renderChatSection([], [escalationAwaiting], digest);
    match(html, /data-escalation="Keep the &quot;night&quot; limit\?"/);
    match(html, /onclick="replyTo\(this\)"/);
    match(html, /awaiting you/);
  });

  it("threads answers under their escalation in the timeline", () => {
    const html = renderChatSection([], [escalationAnswered], digest);
    const escPos = html.indexOf("Which files should the crew review?");
    const ansPos = html.indexOf("These belong to the crew.");
    ok(escPos !== -1 && ansPos !== -1, "both bubbles present");
    ok(escPos < ansPos, "answer follows its escalation in the timeline");
    match(html, /answered/);
    match(html, /evidence: runs\/human-response-2026-12-19\.md/);
  });

  it("orders the conversation: directions steer first, then the crew reports", () => {
    const directions = [{
      file: "operator-direction-2026-12-19.md",
      entries: [{ when: "2026-12-19 17:42", text: "lean on the regex debt" }],
    }];
    const html = renderChatSection(directions, [escalationAwaiting], digest);
    // the contract governs the conversation pane — the triage queue is a navigation
    // index over the same escalations and intentionally mirrors their previews.
    const scroll = html.slice(html.indexOf("chat-scroll"));
    const dirPos = scroll.indexOf("lean on the regex debt");
    const escPos = scroll.indexOf("Keep the &quot;night&quot; limit?");
    ok(dirPos !== -1 && escPos !== -1, `dir at ${dirPos}, escalation at ${escPos}`);
    ok(dirPos < escPos, "directions precede escalations — steering precedes reporting");
    match(html, /tag-direction/);
  });

  it("distinguishes empty states honestly: no report vs a quiet report", () => {
    const noReport = renderChatSection([], [], null);
    match(noReport, /conversation has not started/);
    match(noReport, /Write a direction below/);
    const quiet = renderChatSection([], [], digest);
    match(quiet, /nothing is waiting on you/i);
  });

  it("escapes everything the ledger hands it", () => {
    const evil = [{ text: '<script>alert("x")</script>', answered: false, answers: [] }];
    const html = renderChatSection([], evil, digest);
    doesNotMatch(html, /<script>alert/);
    match(html, /&lt;script&gt;/);
  });
});
