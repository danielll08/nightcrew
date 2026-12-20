import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { writeDirection, readRecentDirections, type DirectionFile } from "./operator-direction.ts";
import { esc, type MorningDigest, type Escalation } from "./console-shared.ts";
import { renderPage } from "./console-shell.ts";

export { renderPage } from "./console-shell.ts";
export type { MorningDigest, Escalation } from "./console-shared.ts";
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

export function parseAnswers(
  responses: Array<{ file: string; content: string }>,
  escalation: string,
): Array<{ when: string; text: string }> {
  // two honest formats live in the ledger:
  //   machine-written (via the console): "## <iso> — operator answer\n\n> <quote>\n\n<text>"
  //   hand-written prose:               "### <n>. \"<escalation quote>\" — <verdict>\n\n<prose>"
  // the ledger is immutable history; the reader is what adapts.
  const out: Array<{ when: string; text: string }> = [];
  const probe = normalize(escalation).slice(0, 40);
  for (const { file, content } of responses) {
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
    if (out.length) continue;
    // hand-written sections: a heading that quotes the escalation, the prose below is the answer
    const sections = content.split(/^### /m).slice(1);
    for (const section of sections) {
      const nl = section.indexOf("\n");
      if (nl === -1) continue;
      const head = section.slice(0, nl).trim();
      const body = section.slice(nl + 1).trim();
      if (probe.length < 20 || !normalize(head).includes(probe.slice(0, 30))) continue;
      const dateMatch = file.match(/(\d{4}-\d{2}-\d{2})/);
      out.push({ when: dateMatch ? dateMatch[1] : "", text: body });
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
      answers: parseAnswers(responses, text),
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

// ---------- chat section ----------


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
          const html = renderPage(buildModel(runsDir), new Date());
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(html);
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
