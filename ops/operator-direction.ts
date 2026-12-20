// operator-direction.ts — the human-to-crew half of the loop.
// The operator writes direction in natural language through the inbox (or by hand —
// same files, same format); the night loop's scan reads recent direction into the
// triage digest. The files are the truth: no hidden state, no database — recency is
// derived from the file names themselves, and everything is greppable in the ledger.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface DirectionEntry {
  when: string; // ISO timestamp written into the entry header
  text: string; // the operator's words, verbatim
}

export interface DirectionFile {
  file: string; // bare file name, e.g. operator-direction-2026-12-20.md
  entries: DirectionEntry[];
}

const FILE_RE = /^operator-direction-(\d{4}-\d{2}-\d{2})\.md$/;

// Write one direction entry into today's ledger file, creating it with the family
// header on first use — same pattern as human-response files.
export function writeDirection(direction: string, runsDir: string, now = new Date()): string {
  const date = now.toISOString().split("T")[0];
  const file = join(runsDir, `operator-direction-${date}.md`);
  if (!existsSync(file)) {
    writeFileSync(
      file,
      `# Operator direction — nightshift ledger\n\n` +
        `Written through the operator inbox (npm run inbox) or by hand — same files, same format.\n` +
        `Direction, not a task list: the crew's triage reads this as the operator's priority\n` +
        `for the coming shifts and chooses concrete work itself, inside the same guard rails.\n`,
    );
  }
  const entry = `\n## ${now.toISOString()} — direction\n\n${direction.trim()}\n`;
  appendFileSync(file, entry);
  return file;
}

// Parse one direction file into its entries. Tolerant of hand-edited files:
// an entry is any "## <iso-ish timestamp> — direction" header plus the lines that
// follow it until the next header; anything else is ignored, never fatal.
export function parseDirectionFile(content: string): DirectionEntry[] {
  const entries: DirectionEntry[] = [];
  const lines = content.split("\n");
  let when: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join("\n").trim();
    if (when && text) entries.push({ when, text });
    buf = [];
  };
  for (const line of lines) {
    const m = line.match(/^##\s+(\S+)\s+—\s+direction\s*$/);
    if (m) {
      flush();
      when = m[1];
    } else if (when) {
      buf.push(line);
    }
  }
  flush();
  return entries;
}

// Read direction files whose date falls inside the recency window (inclusive, UTC
// file-name dates — greppable and honest: the operator can predict exactly what the
// loop will consider by looking at the files). Newest file first.
export function readRecentDirections(runsDir: string, now = new Date(), windowDays = 2): DirectionFile[] {
  let names: string[] = [];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  return names
    .map((name) => {
      const m = name.match(FILE_RE);
      return m ? { name, date: m[1] } : null;
    })
    .filter((x): x is { name: string; date: string } => x !== null && x.date >= cutoff)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(({ name }) => {
      let entries: DirectionEntry[] = [];
      try {
        entries = parseDirectionFile(readFileSync(join(runsDir, name), "utf-8"));
      } catch {
        entries = [];
      }
      return { file: name, entries };
    })
    .filter((f) => f.entries.length > 0);
}

// Render directions as the digest section the triager reads. Empty string when the
// operator has said nothing recently — the section is absent, not blank, because
// absence is itself honest information. Total output capped: the digest is prompt
// input, and prompt size is a real resource.
export function directionDigestSection(files: DirectionFile[], capChars = 1500): string {
  const lines: string[] = [];
  for (const f of files) {
    for (const e of f.entries) {
      lines.push(`- (${e.when}) ${e.text.replace(/\n+/g, " — ")}`);
    }
  }
  if (lines.length === 0) return "";
  let body = lines.join("\n");
  if (body.length > capChars) body = body.slice(0, capChars) + "…";
  return `\n## operator direction — the human has spoken, this outranks everything below\n${body}\n`;
}
