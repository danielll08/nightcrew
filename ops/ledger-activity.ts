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
    const issuesLine = block.match(/^- open-issues: (\d+)/m);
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
    .sort()
    .reverse()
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
