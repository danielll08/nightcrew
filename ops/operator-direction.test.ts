import { strictEqual, ok, deepStrictEqual } from "node:assert";
import { describe, it } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  writeDirection,
  parseDirectionFile,
  readRecentDirections,
  directionDigestSection,
} from "./operator-direction.ts";

function tmpRuns(): string {
  return mkdtempSync(join(tmpdir(), "direction-test-"));
}

describe("operator-direction: writing into the ledger", () => {
  it("creates the direction file with a proper header on first write", () => {
    const runs = tmpRuns();
    const file = writeDirection("lean on the regex debt", runs, new Date("2026-12-20T02:00:00Z"));
    ok(file.endsWith("operator-direction-2026-12-20.md"));
    const content = readFileSync(file, "utf-8");
    ok(content.includes("# Operator direction — nightshift ledger"));
    ok(content.includes("## 2026-12-20T02:00:00.000Z — direction"));
    ok(content.includes("lean on the regex debt"));
  });

  it("appends subsequent directions without clobbering earlier ones", () => {
    const runs = tmpRuns();
    writeDirection("first priority", runs, new Date("2026-12-20T02:00:00Z"));
    writeDirection("second priority", runs, new Date("2026-12-20T03:00:00Z"));
    const file = join(runs, "operator-direction-2026-12-20.md");
    const content = readFileSync(file, "utf-8");
    ok(content.includes("first priority"));
    ok(content.includes("second priority"));
    strictEqual(content.split("# Operator direction").length - 1, 1, "exactly one header");
  });

  it("trims the direction but never alters the words inside", () => {
    const runs = tmpRuns();
    writeDirection("  keep it verbatim — exactly as written  ", runs, new Date("2026-12-20T02:00:00Z"));
    const content = readFileSync(join(runs, "operator-direction-2026-12-20.md"), "utf-8");
    ok(content.includes("keep it verbatim — exactly as written"));
    ok(!content.includes("  keep it verbatim"));
  });
});

describe("operator-direction: parsing", () => {
  it("parses entries back out of a written file — roundtrip", () => {
    const runs = tmpRuns();
    writeDirection("direction alpha", runs, new Date("2026-12-20T02:00:00Z"));
    writeDirection("direction beta\nspanning two lines", runs, new Date("2026-12-20T03:00:00Z"));
    const entries = parseDirectionFile(readFileSync(join(runs, "operator-direction-2026-12-20.md"), "utf-8"));
    strictEqual(entries.length, 2);
    strictEqual(entries[0].text, "direction alpha");
    strictEqual(entries[0].when, "2026-12-20T02:00:00.000Z");
    strictEqual(entries[1].text, "direction beta\nspanning two lines");
  });

  it("tolerates hand-edited files with prose between entries", () => {
    const content = `# Operator direction\n\nsome hand-written note\n\n## 2026-12-19T22:00:00.000Z — direction\n\nreal direction here\n\nrandom trailing prose\n`;
    const entries = parseDirectionFile(content);
    strictEqual(entries.length, 1);
    ok(entries[0].text.includes("real direction here"));
  });

  it("returns nothing for content without direction entries", () => {
    deepStrictEqual(parseDirectionFile("# just a markdown file\nno entries"), []);
  });
});

describe("operator-direction: recency window derives from file names", () => {
  it("includes files inside the window and excludes older ones", () => {
    const runs = tmpRuns();
    writeDirection("fresh direction", runs, new Date("2026-12-20T02:00:00Z"));
    // an older file, written by hand as if from days ago
    writeFileSync(
      join(runs, "operator-direction-2026-12-10.md"),
      "# Operator direction\n\n## 2026-12-10T02:00:00.000Z — direction\n\nstale direction\n",
    );
    const now = new Date("2026-12-20T12:00:00Z");
    const files = readRecentDirections(runs, now, 2);
    strictEqual(files.length, 1);
    strictEqual(files[0].file, "operator-direction-2026-12-20.md");
  });

  it("yesterday's file is still inside the two-day window", () => {
    const runs = tmpRuns();
    writeDirection("said yesterday", runs, new Date("2026-12-19T23:00:00Z"));
    const files = readRecentDirections(runs, new Date("2026-12-20T12:00:00Z"), 2);
    strictEqual(files.length, 1);
  });

  it("returns empty when the runs dir does not exist — honest absence", () => {
    deepStrictEqual(readRecentDirections(join(tmpdir(), "no-such-dir-xyz-123")), []);
  });

  it("skips files that hold no parseable entries", () => {
    const runs = tmpRuns();
    writeFileSync(join(runs, "operator-direction-2026-12-20.md"), "# header only, no entries\n");
    deepStrictEqual(readRecentDirections(runs, new Date("2026-12-20T12:00:00Z"), 2), []);
  });
});

describe("operator-direction: digest section", () => {
  it("renders entries as a prioritized digest section", () => {
    const runs = tmpRuns();
    writeDirection("multi\nline\ndirection", runs, new Date("2026-12-20T02:00:00Z"));
    const files = readRecentDirections(runs, new Date("2026-12-20T12:00:00Z"), 2);
    const section = directionDigestSection(files);
    ok(section.includes("## operator direction"));
    ok(section.includes("outranks everything below"));
    ok(section.includes("multi — line — direction"), "newlines flatten so one entry is one line");
  });

  it("is absent — not blank — when the operator has said nothing", () => {
    strictEqual(directionDigestSection([]), "");
  });

  it("caps very long input with an honest ellipsis", () => {
    const long = "x".repeat(3000);
    const section = directionDigestSection([{ file: "f", entries: [{ when: "w", text: long }] }], 1500);
    ok(section.length < 1700);
    ok(section.includes("…"));
  });
});
