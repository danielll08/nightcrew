// ledger-activity.ts — reads the public nightshift ledger back into a typed activity
// feed for the operator console. Everything here is derived: the ledger files are the
// truth, this module only re-reads them. Tolerant parsing by contract — the ledger is
// written by many versions of the loop, so a line that does not parse is skipped,
// never fatal, and never invented.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export interface CycleEntry {
  cycleId: string;
  at: string; // ISO timestamp from the entry header
  triageAction?: string;
  triageTask?: string;
  triageReason?: string;
  outcome: "merged" | "refused" | "quota-skipped" | "cli-failed" | "delegated-open" | "idle-or-wait";
  outcomeDetail?: string;
  mergeSha?: string;
  gate?: string;
  openIssues?: number;
}

export interface ShiftStatus {
  phase: "running" | "completed" | "quiet";
  cycleSeq?: number;
  delegationsUsed?: number;
  shiftStartedAt?: string;
  lastCycleAt?: string;
  minutesSinceLastCycle?: number;
  reportToday: boolean;
}

// Parse one nightshift log into cycle entries. Entries are delimited by "## Cycle "
// headers; inside an entry we only look at single-line bullet fields, which is what
// the loop writes. Any entry missing its header essentials is dropped silently —
// partial truth is honest, invented truth is not.
export function parseNightshiftLog(content: string): CycleEntry[] {
  const entries: CycleEntry[] = [];
  const blocks = content.split(/^## Cycle /m).slice(1);
  for (const block of blocks) {
    const headerMatch = block.match(/^(cyc-\d{8}-\d+)\s+—\s+(\S+)/);
    if (!headerMatch) continue;
    const [, cycleId, at] = headerMatch;
    const entry: CycleEntry = { cycleId, at, outcome: "idle-or-wait" };

    const triageLine = block.match(/^- triage: (\{.*\})$/m);
    if (triageLine) {
      try {
        const t = JSON.parse(triageLine[1]);
        if (typeof t.action === "string") entry.triageAction = t.action;
        if (typeof t.task === "string") entry.triageTask = t.task;
        if (typeof t.reason === "string") entry.triageReason = t.reason;
      } catch {
        // an unparseable triage line is real ledger content — the entry still stands
      }
    }

    const gateLine = block.match(/^- gate: (\S+)/m);
    if (gateLine) entry.gate = gateLine[1];
    // a scan only measures when it carried the issue detail ("— top: …"); bare lines are
    // degraded-scan artifacts — in the production ledger all 48 of them read zero alongside
    // gate ERROR. a broken thermometer is not a measurement, so it never enters the series.
    const issuesLine = block.match(/^- open-issues: (\d+) — top/m);
    if (issuesLine) entry.openIssues = Number.parseInt(issuesLine[1], 10);

    // outcome precedence: a merge line is final; otherwise the first hard signal wins
    const merged = block.match(/^- merge: merged ([0-9a-f]{7,40})/m);
    const skippedVerification = block.match(/^- merge: skipped/m);
    const quota = block.match(/^delegation skipped: quota reached/m);
    const spawnFail = block.match(/^- delegation: spawned - cli exit ([1-9]\d*)/m);
    const spawned = block.match(/^- delegation: spawned/m);
    if (merged) {
      entry.outcome = "merged";
      entry.mergeSha = merged[1];
    } else if (skippedVerification) {
      entry.outcome = "refused";
      entry.outcomeDetail = "merge guard refused — verification failed or no commits";
    } else if (quota) {
      entry.outcome = "quota-skipped";
      entry.outcomeDetail = "delegation skipped: quota reached";
    } else if (spawnFail) {
      entry.outcome = "cli-failed";
      entry.outcomeDetail = `worker cli exit ${spawnFail[1]}`;
    } else if (spawned) {
      entry.outcome = "delegated-open";
      entry.outcomeDetail = "worker spawned — outcome in a later cycle";
    }
    entries.push(entry);
  }
  return entries;
}

// Read the newest cycles across the recent nightshift logs, newest first.
export function readRecentActivity(runsDir: string, limit = 12): CycleEntry[] {
  let names: string[] = [];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  const logs = names
    .filter((f) => /^nightshift-\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 2); // tonight and yesterday — older history is in git for anyone who wants it
  const all: CycleEntry[] = [];
  for (const name of logs) {
    try {
      all.push(...parseNightshiftLog(readFileSync(join(runsDir, name), "utf-8")));
    } catch {
      // a night that cannot be read simply has no entries — the ledger admits what it holds
    }
  }
  return all.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

// Derive the shift's live status without any hidden state: liveness is the freshness
// of the newest ledger entry, completion is the presence of today's morning report,
// and the state file only refines what the ledger already implies.
export function readShiftStatus(runsDir: string, stateDir: string, now = new Date()): ShiftStatus {
  // a shift ending near midnight writes its report under the UTC date of the writing
  // moment — so completion is "a report exists inside the recent window", not "a report
  // exists for today's date". same greppable recency philosophy as operator direction.
  let reportToday = false;
  try {
    const cutoff = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    reportToday = readdirSync(runsDir).some(
      (f) => /^morning-report-(\d{4}-\d{2}-\d{2})\.md$/.test(f) && f.slice("morning-report-".length, -3) >= cutoff,
    );
  } catch {
    reportToday = false;
  }
  const activity = readRecentActivity(runsDir, 1);
  const lastCycleAt = activity[0]?.at;
  const minutesSinceLastCycle = lastCycleAt ? (now.getTime() - new Date(lastCycleAt).getTime()) / 60000 : undefined;

  let cycleSeq: number | undefined;
  let delegationsUsed: number | undefined;
  let shiftStartedAt: string | undefined;
  try {
    const state = JSON.parse(readFileSync(join(stateDir, "night-state.json"), "utf-8"));
    if (typeof state.cycleSeq === "number") cycleSeq = state.cycleSeq;
    if (typeof state.delegationsUsed === "number") delegationsUsed = state.delegationsUsed;
    if (typeof state.shiftStartedAt === "string") shiftStartedAt = state.shiftStartedAt;
  } catch {
    // no state file — the ledger alone still tells the truth, just with fewer numbers
  }

  // cycles run on a 20-minute cadence: fresher than 25 minutes means the loop is alive
  const phase: ShiftStatus["phase"] =
    minutesSinceLastCycle !== undefined && minutesSinceLastCycle < 25 ? "running" : reportToday ? "completed" : "quiet";
  return { phase, cycleSeq, delegationsUsed, shiftStartedAt, lastCycleAt, minutesSinceLastCycle, reportToday };
}

// ---------- aggregation for the console's statistics section ----------

export interface NightAggregate {
  date: string;
  cycles: number;
  merged: number;
  refused: number;
  quotaSkipped: number;
  cliFailed: number;
  delegatedOpen: number;
  idle: number;
}

export interface NightAggregation {
  nights: NightAggregate[]; // oldest first — charts read left to right
  totals: { cycles: number; merged: number; refused: number; nights: number };
  // every scan line that carried an open-issues count, chronological across nights.
  // nights without scan lines simply contribute no points — a gap, never an invention.
  openIssuesSeries: Array<{ at: string; count: number }>;
}

export function aggregateNights(runsDir: string): NightAggregation {
  const empty = {
    nights: [],
    totals: { cycles: 0, merged: 0, refused: 0, nights: 0 },
    openIssuesSeries: [],
  } satisfies NightAggregation;
  let names: string[] = [];
  try {
    names = readdirSync(runsDir);
  } catch {
    return empty;
  }
  const logs = names
    .filter((f) => /^nightshift-\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort((a, b) => a.localeCompare(b));
  const nights: NightAggregate[] = [];
  const openIssuesSeries: Array<{ at: string; count: number }> = [];
  for (const name of logs) {
    const date = name.slice("nightshift-".length, -3);
    let entries: CycleEntry[] = [];
    try {
      entries = parseNightshiftLog(readFileSync(join(runsDir, name), "utf-8"));
    } catch {
      continue; // an unreadable night is absent from the chart, not a zero — zeros would lie
    }
    const agg: NightAggregate = {
      date,
      cycles: entries.length,
      merged: 0,
      refused: 0,
      quotaSkipped: 0,
      cliFailed: 0,
      delegatedOpen: 0,
      idle: 0,
    };
    for (const e of entries) {
      if (e.outcome === "merged") agg.merged += 1;
      else if (e.outcome === "refused") agg.refused += 1;
      else if (e.outcome === "quota-skipped") agg.quotaSkipped += 1;
      else if (e.outcome === "cli-failed") agg.cliFailed += 1;
      else if (e.outcome === "delegated-open") agg.delegatedOpen += 1;
      else agg.idle += 1;
      if (typeof e.openIssues === "number") openIssuesSeries.push({ at: e.at, count: e.openIssues });
    }
    nights.push(agg);
  }
  openIssuesSeries.sort((a, b) => a.at.localeCompare(b.at));
  return {
    nights,
    totals: {
      cycles: nights.reduce((s, n) => s + n.cycles, 0),
      merged: nights.reduce((s, n) => s + n.merged, 0),
      refused: nights.reduce((s, n) => s + n.refused, 0),
      nights: nights.length,
    },
    openIssuesSeries,
  };
}

// The newest night's cycles in chronological order — the timeline strip of the last shift.
export function shiftTimeline(runsDir: string): CycleEntry[] {
  let names: string[] = [];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  const newest = names
    .filter((f) => /^nightshift-\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort((a, b) => a.localeCompare(b))
    .pop();
  if (!newest) return [];
  try {
    return parseNightshiftLog(readFileSync(join(runsDir, newest), "utf-8")).sort((a, b) => a.at.localeCompare(b.at));
  } catch {
    return [];
  }
}
