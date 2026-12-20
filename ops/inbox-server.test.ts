import { strictEqual, ok, deepStrictEqual } from "node:assert";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  parseMorningReport,
  latestMorningReport,
  isAnswered,
  parseAnswers,
  buildEscalations,
  writeAnswer,
  renderPage,
  createInboxServer,
} from "./inbox-server.ts";

function mkModel(overrides: Record<string, unknown> = {}) {
  return {
    digest: null,
    escalations: [],
    directions: [],
    activity: [],
    status: null,
    aggregation: { nights: [], totals: { cycles: 0, merged: 0, refused: 0, nights: 0 }, openIssuesSeries: [] },
    timeline: [],
    ...overrides,
  } as never;
}

const SAMPLE_REPORT = `# Morning Report: Nightshift 2026-12-18

**Shift Date:** 2026-12-18  
**Elapsed Hours:** 18.75  
**Cycles Completed:** 63  

---

## What happened overnight
The shift was defined by a persistent struggle against quota limitations.

## Crashes and recoveries
We experienced 24 distinct restart events.

## Needs your attention
*   **Sonar Status:** Gate is **OK**, but we have **20 open issues**.
*   **Critical Debt:** We have three [MAJOR] performance issues in \`ops/event-stream.ts\` (lines 280, 288, and 302).
*   **Operational Handover:** The automated delegation is currently hitting a hard quota wall. Please review the delegation limit settings.

## Stats Appendix
*   **Cycles completed:** 63
*   **Restart events:** 24
*   **Sonar Coverage:** 86% (stale)

Built-with: Tirion`;

function freshRuns(): string {
  const dir = mkdtempSync(join(tmpdir(), "inbox-test-"));
  return dir;
}

describe("inbox-server: morning report parsing", () => {
  it("extracts date, metrics, escalations and stats from a verbatim report", () => {
    const d = parseMorningReport(SAMPLE_REPORT, "runs/morning-report-2026-12-18.md");
    ok(d);
    strictEqual(d!.date, "2026-12-18");
    strictEqual(d!.elapsedHours, "18.75");
    strictEqual(d!.cycles, "63");
    strictEqual(d!.needsAttention.length, 3);
    ok(d!.needsAttention[1].includes("three [MAJOR] performance issues"));
    ok(!d!.needsAttention[1].includes("**"), "markdown bold stripped for display");
    deepStrictEqual(d!.stats[0], ["Cycles completed", "63"]);
    ok(d!.happened.includes("persistent struggle"));
  });

  it("returns null for content that is not a morning report", () => {
    strictEqual(parseMorningReport("# just a log\nno report here", "x"), null);
  });

  it("picks the newest parseable report in the runs dir", () => {
    const dir = freshRuns();
    writeFileSync(join(dir, "morning-report-2026-12-17.md"), SAMPLE_REPORT.replace("2026-12-18", "2026-12-17"));
    writeFileSync(join(dir, "morning-report-2026-12-18.md"), SAMPLE_REPORT);
    writeFileSync(join(dir, "nightshift-2026-12-18.md"), "# log only");
    const d = latestMorningReport(dir);
    ok(d);
    strictEqual(d!.date, "2026-12-18");
  });

  it("degrades to null when the runs dir does not exist", () => {
    strictEqual(latestMorningReport(join(tmpdir(), "inbox-test-nonexistent-dir")), null);
  });
});

describe("inbox-server: answered detection derives from the ledger", () => {
  const escalation = "Operational Handover: The automated delegation is currently hitting a hard quota wall. Please review the delegation limit settings.";
  const response = `## What the report escalated, and the answers

### 1. "Please review the delegation limit settings" — done

\`NIGHT_MAX_DELEGATIONS\` raised 8 → 12 in the production environment.`;

  it("detects an answered escalation via fuzzy distinctive-span matching", () => {
    ok(isAnswered(escalation, [response]));
  });

  it("reports unanswered when the ledger holds no matching response", () => {
    ok(!isAnswered(escalation, ["## unrelated notes about weather"]));
    ok(!isAnswered(escalation, []));
  });

  it("never fabricates answers for very short escalations", () => {
    ok(!isAnswered("short", ["short answer text here"]));
  });
});

describe("inbox-server: writing answers into the ledger", () => {
  it("creates the human-response file with a proper header on first answer", () => {
    const dir = freshRuns();
    const file = writeAnswer("test escalation text", "my answer, in my words", dir, new Date("2026-12-19T07:30:00Z"));
    const content = readFileSync(file, "utf-8");
    ok(content.startsWith("# Human response"));
    ok(content.includes("> test escalation text"));
    ok(content.includes("my answer, in my words"));
    ok(content.includes("2026-12-19T07:30:00.000Z — operator answer"));
  });

  it("appends subsequent answers without clobbering earlier ones", () => {
    const dir = freshRuns();
    writeAnswer("first escalation", "first answer", dir, new Date("2026-12-19T07:30:00Z"));
    writeAnswer("second escalation", "second answer", dir, new Date("2026-12-19T08:00:00Z"));
    const content = readFileSync(join(dir, "human-response-2026-12-19.md"), "utf-8");
    ok(content.includes("first answer"));
    ok(content.includes("second answer"));
    strictEqual((content.match(/operator answer/g) || []).length, 2);
  });

  it("truncates very long escalation quotes with an honest ellipsis", () => {
    const dir = freshRuns();
    const long = "x".repeat(300);
    writeAnswer(long, "answer", dir, new Date("2026-12-19T07:30:00Z"));
    const content = readFileSync(join(dir, "human-response-2026-12-19.md"), "utf-8");
    ok(content.includes("…"));
    ok(!content.includes("x".repeat(250)));
  });

  it("roundtrips: an answer written is detected as answered and parseable", () => {
    const dir = freshRuns();
    const esc = "Critical Debt: three [MAJOR] performance issues in ops/event-stream.ts need fixes.";
    writeAnswer(esc, "leave them to the crew — these belong to them", dir, new Date("2026-12-19T07:30:00Z"));
    const content = readFileSync(join(dir, "human-response-2026-12-19.md"), "utf-8");
    ok(isAnswered(esc, [content]));
    const answers = parseAnswers([{ file: "human-response-test.md", content: content }], esc);
    strictEqual(answers.length, 1);
    ok(answers[0].text.includes("leave them to the crew"));
  });
});

describe("inbox-server: page rendering", () => {
  it("renders the digest with metrics and honest empty states", () => {
    const d = parseMorningReport(SAMPLE_REPORT, "runs/x.md")!;
    const escs = buildEscalations(d, []);
    const html = renderPage(mkModel({ digest: d, escalations: escs }), new Date("2026-12-19T08:00:00Z"));
    ok(html.includes("morning digest — 2026-12-18"));
    ok(html.includes("awaiting you"));
    ok(html.includes("crew — escalation 1"));
    ok(!html.includes("undefined"));
  });

  it("renders an honest empty state when no report exists", () => {
    const html = renderPage(mkModel(), new Date());
    ok(html.includes("no morning report yet"));
    ok(html.includes("npm run night"));
  });

  it("escapes html in escalation text — no injection through markdown", () => {
    const d = parseMorningReport(SAMPLE_REPORT, "runs/x.md")!;
    const evil = { ...d, needsAttention: ["<script>alert(1)</script>"] };
    const escs = buildEscalations(evil, []);
    const html = renderPage(mkModel({ digest: evil, escalations: escs }), new Date());
    ok(!html.includes("<script>alert(1)</script>"));
    ok(html.includes("&lt;script&gt;"));
  });
});

describe("inbox-server: http surface", () => {
  it("serves the page at / and accepts answers at /answer", async () => {
    const dir = freshRuns();
    writeFileSync(join(dir, "morning-report-2026-12-18.md"), SAMPLE_REPORT);
    const server = createInboxServer(dir);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    try {
      const page = await fetch(`http://127.0.0.1:${port}/`);
      strictEqual(page.status, 200);
      const html = await page.text();
      ok(html.includes("operator console"));

      const bad = await fetch(`http://127.0.0.1:${port}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ escalation: "", answer: "" }),
      });
      strictEqual(bad.status, 400);

      const esc = "Critical Debt: three [MAJOR] performance issues need attention.";
      const res = await fetch(`http://127.0.0.1:${port}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ escalation: esc, answer: "test answer through http" }),
      });
      strictEqual(res.status, 200);
      const data = await res.json();
      ok(data.ok);
      const written = readFileSync(data.file, "utf-8");
      ok(written.includes("test answer through http"));

      const notFound = await fetch(`http://127.0.0.1:${port}/nowhere`);
      strictEqual(notFound.status, 404);
    } finally {
      server.close();
    }
  });

  it("refuses invalid json bodies without writing anything", async () => {
    const dir = freshRuns();
    const server = createInboxServer(dir);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not json at all{{{",
      });
      strictEqual(res.status, 400);
      strictEqual(readdirCount(dir), 0);
    } finally {
      server.close();
    }
  });

  it("serves the direction composer and accepts directions at /direction", async () => {
    const dir = freshRuns();
    const server = createInboxServer(dir);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    try {
      const page = await fetch(`http://127.0.0.1:${port}/`);
      const html = await page.text();
      ok(html.includes("chat-composer"), "composer renders even with no report in the ledger");

      const empty = await fetch(`http://127.0.0.1:${port}/direction`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ direction: "   " }),
      });
      strictEqual(empty.status, 400);

      const res = await fetch(`http://127.0.0.1:${port}/direction`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ direction: "lean on the regex debt tonight" }),
      });
      strictEqual(res.status, 200);
      const data = await res.json();
      ok(data.ok);
      const written = readFileSync(data.file, "utf-8");
      ok(written.includes("lean on the regex debt tonight"));
      ok(data.file.includes("operator-direction-"), "lands in the operator-direction ledger family");

      // after writing, the page renders the direction as a bubble with its evidence line
      const page2 = await fetch(`http://127.0.0.1:${port}/`);
      const html2 = await page2.text();
      ok(html2.includes("lean on the regex debt tonight"));
      ok(html2.includes("evidence: runs/operator-direction-"));
    } finally {
      server.close();
    }
  });
});

import { readdirSync } from "node:fs";
function readdirCount(dir: string): number {
  return readdirSync(dir).length;
}

describe("morning report format drift — the ledger is immutable, the reader adapts", () => {
  it("parses the '# Night Shift Report:' title variant (production 12-19)", () => {
    const md = `# Night Shift Report: 2026-12-19
**Elapsed Hours:** 11.66 | **Cycles Completed:** 42

## what happened overnight
Lowercase headings, quota walls.

## needs your attention
- **Sonar Gate:** Status is **OK**, but we have 16 open issues.

## stats appendix
- **Cycles completed:** 42
`;
    const r = parseMorningReport(md, "runs/morning-report-2026-12-19.md");
    ok(r, "parses");
    strictEqual(r!.date, "2026-12-19");
    strictEqual(r!.cycles, "42");
    ok(r!.happened.includes("Lowercase headings"));
    strictEqual(r!.needsAttention.length, 1);
    strictEqual(r!.stats.length, 1);
  });

  it("parses headings carrying '— …' suffixes (production 12-17)", () => {
    const md = `this report was composed without model assistance because: test fixture

## what happened overnight — the narrative
A degraded night.

## needs your attention — actionable triage & quality gate status
- Review the quota wall.

## stats appendix — the raw numbers
- **Commits:** 10
`;
    const r = parseMorningReport(md, "runs/morning-report-2026-12-17.md");
    ok(r, "parses");
    ok(r!.happened.includes("degraded"));
    strictEqual(r!.needsAttention.length, 1);
    strictEqual(r!.stats.length, 1);
  });

  it("falls back to the filename date when the report has no title (production 12-16)", () => {
    const md = `this report was composed without model assistance because: forced error via environment

## what happened overnight
No title at all this night.
`;
    const r = parseMorningReport(md, "runs/morning-report-2026-12-16.md");
    ok(r, "parses");
    strictEqual(r!.date, "2026-12-16");
  });

  it("still returns null when no date exists anywhere — never invents one", () => {
    const r = parseMorningReport("# some undated document\n", "runs/random-file.md");
    strictEqual(r, null);
  });
});

describe("activity feed rendering", () => {
  it("collapses consecutive identical outcomes into one row with count and cycle span", () => {
    const html = renderPage(
      mkModel({
        activity: [
          { cycleId: "cyc-20261219-271", at: "2026-12-19T22:51:00Z", outcome: "quota-skipped", triageTask: "Fix regex", outcomeDetail: "x" },
          { cycleId: "cyc-20261219-270", at: "2026-12-19T22:31:00Z", outcome: "quota-skipped", triageTask: "Fix regex", outcomeDetail: "x" },
          { cycleId: "cyc-20261219-269", at: "2026-12-19T22:11:00Z", outcome: "quota-skipped", triageTask: "Fix regex", outcomeDetail: "x" },
          { cycleId: "cyc-20261219-243", at: "2026-12-19T19:00:00Z", outcome: "merged", triageTask: "Fix regex at :405", mergeSha: "56d6296aaaa" },
        ],
      }),
      new Date("2026-12-20T02:00:00Z"),
    );
    ok(html.includes("×3"), "count chip rendered");
    ok(html.includes("#270–#271") === false, "span uses first and last of group");
    ok(html.includes("merged 56d6296"), "merge sha still visible");
    const quotaRows = html.split('class="badge quota"').length - 1;
    strictEqual(quotaRows, 1, "the three identical quota rows collapse to one badge");
  });

  it("renders the live strip for a running shift", () => {
    const html = renderPage(
      mkModel({ status: { phase: "running", cycleSeq: 12, delegationsUsed: 3, reportToday: false, minutesSinceLastCycle: 4 } }),
      new Date(),
    );
    ok(html.includes("shift running"), "running label");
    ok(html.includes("cycle 12"), "cycle number");
  });

  it("renders the quiet strip when nothing is happening", () => {
    const html = renderPage(mkModel({ status: { phase: "quiet", reportToday: false } }), new Date());
    ok(html.includes("quiet"), "quiet label");
    ok(!html.includes("shift running"), "not running");
  });
});

describe("stats section rendering", () => {
  const agg = {
    nights: [
      { date: "2026-12-18", cycles: 63, merged: 4, refused: 12, quotaSkipped: 41, cliFailed: 0, delegatedOpen: 0, idle: 6 },
      { date: "2026-12-19", cycles: 42, merged: 8, refused: 4, quotaSkipped: 28, cliFailed: 0, delegatedOpen: 0, idle: 2 },
    ],
    totals: { cycles: 105, merged: 12, refused: 16, nights: 2 },
    openIssuesSeries: [
      { at: "2026-12-18T10:00:00Z", count: 20 },
      { at: "2026-12-19T10:00:00Z", count: 16 },
    ],
  };

  it("renders the figures card with honest totals and neutral deltas", () => {
    const html = renderPage(mkModel({ aggregation: agg }), new Date());
    ok(html.includes(">105<"), "total cycles");
    ok(html.includes(">12<"), "total merges");
    ok(html.includes(">16<"), "total refusals");
    ok(html.includes("+4 vs. previous night"), "merge delta honest and neutral");
    ok(!html.includes('class="delta up"') && !html.includes('class="delta-pill up"'), "no verdict colors on deltas");
  });

  it("renders burndown and outcome charts when data exists, omits them when empty", () => {
    const html = renderPage(mkModel({ aggregation: agg }), new Date());
    ok(html.includes("debt burndown"), "burndown card");
    ok(html.includes("shape of each night"), "outcomes card");
    const empty = renderPage(mkModel(), new Date());
    ok(!empty.includes("debt burndown"), "no empty chart cards");
    ok(!empty.includes("shape of each night"), "no empty outcome card");
  });

  it("renders the rhythm strip only with a timeline of at least two cycles", () => {
    const html = renderPage(
      mkModel({
        timeline: [
          { cycleId: "cyc-20261219-230", at: "2026-12-19T12:00:00Z", outcome: "merged" },
          { cycleId: "cyc-20261219-231", at: "2026-12-19T13:00:00Z", outcome: "refused" },
        ],
      }),
      new Date(),
    );
    ok(html.includes("rhythm of the last shift"), "strip present");
    ok(html.includes("1 merge"), "merge count in copy");
  });

  it("sidebar carries the awaiting-answers badge and both nav targets", () => {
    const escs = [
      { text: "one", answered: false, answers: [] },
      { text: "two", answered: false, answers: [] },
      { text: "three", answered: true, answers: [] },
    ] as never;
    const html = renderPage(mkModel({ escalations: escs }), new Date());
    ok(html.includes('data-view="stats"'), "stats nav");
    ok(html.includes('data-view="chat"'), "chat nav");
    ok(html.includes('class="count attn">2<'), "two awaiting shown on chat nav");
  });

  it("both sections render in one page load — the toggle is client-side only", () => {
    const html = renderPage(mkModel({ aggregation: agg }), new Date());
    ok(html.includes('id="view-stats"'), "stats section present");
    ok(html.includes('id="view-chat"'), "chat section present");
    ok(html.includes("hashchange"), "client-side toggle, no hidden server state");
  });
});
