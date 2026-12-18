/**
 * event-stream.ts — zero-dependency ESM observability parser for autonomous
 * agent crew artifacts: shift-log markdown, orchestrator stdout, scan files.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface EventSource {
  file: string;
  line: number;
}

export type EventType =
  | "cycle-start"
  | "cycle-complete"
  | "shift-complete"
  | "scan"
  | "candidate"
  | "sonar"
  | "delegation"
  | "memory-read"
  | "memory-write"
  | "commit"
  | "verify"
  | "merge-ok"
  | "merge-refused"
  | "orphan-found"
  | "orphan-merged"
  | "orphan-refused"
  | "crash"
  | "restart"
  | "triage-decision"
  | "model-selected"
  | "cli-tail"
  | "unparsed";

export interface Event {
  t: string | null;
  type: EventType;
  cycleId?: string;
  detail: string;
  source: EventSource;
  [key: string]: unknown;
}

export interface ParseOptions {
  file?: string;
  fallbackTime?: string | null;
  t?: string | null;
}

export interface JSONLParseOptions {
  file?: string;
}

const ISO_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/;
const CYCLE_RE = /cyc-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/;
const SIGNAL_NAMES: Readonly<Record<number, string>> = Object.freeze({
  129: "SIGHUP", 130: "SIGINT", 134: "SIGABRT", 137: "SIGKILL", 139: "SIGSEGV", 143: "SIGTERM",
});

/** Normalize any ISO timestamp found in a string, or return null. */
function toIso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = value.match(ISO_RE);
  if (!m) return null;
  const ms = Date.parse(m[0]);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Remove ISO timestamps embedded in inline field values. */
function stripTimestamps(value: unknown): string {
  return String(value).replace(new RegExp(ISO_RE.source, "g"), "").replace(/\s{2,}/g, " ").trim();
}

/** Extract the first ISO timestamp in a line, if any. */
function inlineTimestamp(line: string): string | null {
  const m = line.match(ISO_RE);
  return m ? toIso(m[0]) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Base event object with only schema-owned keys (no undefined values). */
function makeEvent(
  type: EventType,
  detail: string,
  t: string | null,
  cycleId: string | null | undefined,
  file: string,
  line: number,
  extra: Record<string, unknown> = {},
): Event {
  const ev: Event = { t: t ?? null, type, ...(cycleId ? { cycleId } : {}), detail, source: { file, line } };
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) ev[k] = v;
  return ev;
}

interface UnparsedInput {
  t: string | null;
  cycleId?: string | null;
  raw: string;
  source: EventSource;
  reason: string;
}

function pushUnparsed(events: Event[], { t, cycleId, raw, source, reason }: UnparsedInput): void {
  events.push(makeEvent("unparsed", raw.trim(), t, cycleId, source.file, source.line, { reason }));
}

interface NormalizedOptions {
  file: string;
  fallbackTime: string | null;
}

function normalizeOptions(options: ParseOptions | null | undefined, defaultFile: string): NormalizedOptions {
  const o: ParseOptions = options && typeof options === "object" ? options : {};
  return {
    file: typeof o.file === "string" && o.file ? o.file : defaultFile,
    fallbackTime: toIso(o.fallbackTime ?? o.t ?? ""),
  };
}

export const EVENT_TYPES: readonly EventType[] = Object.freeze([
  "cycle-start", "cycle-complete", "shift-complete", "scan", "candidate",
  "sonar", "delegation", "memory-read", "memory-write", "commit", "verify",
  "merge-ok", "merge-refused", "orphan-found", "orphan-merged", "orphan-refused",
  "crash", "restart", "triage-decision", "model-selected", "cli-tail", "unparsed",
] as EventType[]);
// === parseShiftLog =========================================================

function parseExitCode(raw: unknown): number | string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (/^null$/i.test(s)) return null;
  return /^-?\d+$/.test(s) ? Number(s) : s;
}

interface DelegationState {
  exitCode: number | string | null;
  branch?: string;
  commits: number;
}

interface VerifyState {
  verdict: string;
  exitCode?: number;
}

interface TriageState {
  action: string;
  risk?: string;
  task?: string;
  reason?: string;
}

interface CycleState {
  cycleId: string | null;
  scanEvent: Event | null;
  triage: TriageState | null;
  delegation: DelegationState | null;
  verify: VerifyState | null;
  mergeType: string | null;
  memoryWritten: boolean;
}

interface PendingTriage {
  text: string;
  line: number;
  t: string | null;
  cycleId: string | null;
}

interface CandidatesData {
  todo?: string;
  coverage?: string;
  incompleteSeams?: string[];
  staleWorktrees?: number | string;
  selfDirected?: string[];
  [key: string]: unknown;
}

interface SonarData {
  gate?: string;
  openIssues?: number | string;
  openIssuesNote?: string;
  coverage?: string;
  issues?: string[];
  [key: string]: unknown;
}

function delegationOutcome(deg: DelegationState | null, verify: VerifyState | null, mergeType: string | null): string {
  if (!deg || deg.exitCode !== 0) return "cli-failed";
  if (!verify || verify.verdict !== "pass") return "verification-failed";
  if (!deg.commits || deg.commits <= 0) return "no-commits";
  return mergeType === "merge-ok" ? "merged" : "verification-failed";
}

/**
 * Parse a Nightshift-style markdown shift log (or a scan artifact) into typed
 * events. Never throws; unrecognizable non-empty lines become `unparsed`.
 */
export function parseShiftLog(markdown: unknown, options: ParseOptions = {}): Event[] {
  const { file, fallbackTime } = normalizeOptions(options, "shiftlog.md");
  const text = typeof markdown === "string" ? markdown : "";
  const lines = text.split(/\r?\n/);
  const events: Event[] = [];
  let currentCycleId: string | null = null;
  let currentT: string | null = null;
  let section: string | null = null;
  let cycleState: CycleState | null = null;
  let pendingTriage: PendingTriage | null = null;

  function newCycleState(cycleId: string | null): CycleState {
    return { cycleId, scanEvent: null, triage: null, delegation: null, verify: null, mergeType: null, memoryWritten: false };
  }
  function ensureScanEvent(t: string | null, lineNo: number): Event | null {
    if (!cycleState) return null;
    if (!cycleState.scanEvent) {
      cycleState.scanEvent = makeEvent("scan", cycleState.cycleId ? `Cycle ${cycleState.cycleId} scan` : "scan", t, cycleState.cycleId, file, lineNo);
    }
    return cycleState.scanEvent;
  }

  function emitMemoryWrite(t: string | null, lineNo: number): void {
    const cs = cycleState;
    if (!cs || cs.memoryWritten || !cs.delegation) return;
    cs.memoryWritten = true;
    const outcome = delegationOutcome(cs.delegation, cs.verify, cs.mergeType);
    const task = cs.triage?.task || "";
    const detail = `Delegation memory write: ${cs.cycleId}: ${outcome}${task ? ` — ${task}` : ""}`;
    events.push(makeEvent("memory-write", detail, t, cs.cycleId, file, lineNo, { targetCycleId: cs.cycleId, outcome, ...(task ? { task } : {}) }));
  }

  function startCycle(cycleId: string, t: string | null, lineNo: number, rawHeader: string | null): void {
    currentCycleId = cycleId;
    currentT = t;
    section = null;
    pendingTriage = null;
    cycleState = newCycleState(cycleId);
    events.push(makeEvent("cycle-start", rawHeader ? `Cycle ${cycleId} started` : `Cycle ${cycleId}`, t, cycleId, file, lineNo, { header: rawHeader || undefined }));
  }

  function emitTriage(obj: Record<string, unknown>, t: string | null, lineNo: number): void {
    const action = typeof obj.action === "string" ? obj.action : typeof obj.decision === "string" ? obj.decision : "unknown";
    const risk = typeof obj.risk === "string" ? obj.risk : undefined;
    const task = typeof obj.task === "string" ? obj.task : undefined;
    const reason = typeof obj.reason === "string" ? obj.reason : undefined;
    const detail = `Triage decision: ${action}${risk ? ` (${risk})` : ""}${task ? ` — ${task}` : reason ? ` — ${reason}` : ""}`;
    const extra: Record<string, unknown> = { action, ...(risk ? { risk } : {}), ...(task ? { task } : {}), ...(reason ? { reason } : {}) };
    events.push(makeEvent("triage-decision", detail, t, currentCycleId, file, lineNo, extra));
    if (cycleState) cycleState.triage = { action, risk, task, reason };
  }

  function finishPendingTriage(raw: string): void {
    const pt = pendingTriage;
    pendingTriage = null;
    if (!pt) return;
    try {
      const obj: unknown = JSON.parse(raw);
      if (isRecord(obj)) {
        emitTriage(obj, pt.t, pt.line);
        return;
      }
    } catch { /* fall through to unparsed */ }
    pushUnparsed(events, { t: pt.t, cycleId: pt.cycleId, raw, source: { file, line: pt.line }, reason: "invalid triage JSON" });
  }
  function handleHeading(trimmed: string): boolean {
    if (/^#{2,6}\s+candidates\s*$/i.test(trimmed)) { section = "candidates"; return true; }
    if (/^#{2,6}\s+self-directed\s+candidates\s*$/i.test(trimmed)) { section = "self-directed"; return true; }
    if (/^#{2,6}\s+sonar\s*$/i.test(trimmed)) { section = "sonar"; return true; }
    if (/^#{2,6}\s+delegation\s+memory\s*$/i.test(trimmed)) { section = "delegation-memory"; return true; }
    return false;
  }

  function parseScanLine(trimmed: string, t: string | null, lineNo: number): boolean {
    const m = trimmed.match(/^(?:-\s*)?Cycle\s+(cyc-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\s+scan:\s*(.*)$/i);
    if (!m) return false;
    const cycleId = m[1];
    const payload = m[2].trim();
    if (!cycleState || cycleState.cycleId !== cycleId) {
      if (!currentCycleId) { currentCycleId = cycleId; cycleState = newCycleState(cycleId); }
    }
    const ev = makeEvent("scan", payload || `Cycle ${cycleId} scan`, t, cycleId, file, lineNo);
    const rc = payload.match(/(\d+)\s+recent commits/i);
    const cf = payload.match(/crew:\s*(\d+)\s+files/i);
    const of = payload.match(/ops:\s*(\d+)\s+files/i);
    if (rc) ev.recentCommits = Number(rc[1]);
    if (cf) ev.crewFiles = Number(cf[1]);
    if (of) ev.opsFiles = Number(of[1]);
    if (cycleState) cycleState.scanEvent = ev;
    events.push(ev);
    return true;
  }

  function parseGitLog(payload: string, t: string | null, lineNo: number): void {
    const clean = payload.trim();
    if (!clean || /^(none|no git output)$/i.test(clean)) return;
    const tokens = clean.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
    for (const token of tokens) {
      const m = token.match(/^([0-9a-f]{7,64})(?:\s+(.*))?$/i);
      if (m) {
        const hash = m[1];
        const subject = (m[2] || "").trim();
        events.push(makeEvent("commit", `Commit ${hash}${subject ? `: ${subject}` : ""}`, t, currentCycleId, file, lineNo, { hash, ...(subject ? { subject } : {}) }));
      } else {
        pushUnparsed(events, { t, cycleId: currentCycleId, raw: token, source: { file, line: lineNo }, reason: "invalid git log token" });
      }
    }
  }
  function handleDelegation(payload: string, t: string | null, lineNo: number): void {
    const p = payload.trim();
    if (!p) {
      pushUnparsed(events, { t, cycleId: currentCycleId, raw: "delegation:", source: { file, line: lineNo }, reason: "empty delegation payload" });
      return;
    }
    const spawned = /^spawned\b/i.test(p);
    const phase = spawned ? "spawned" : (/^(skipped|postponed|aborted|failed|refused|cancelled)\b/i.exec(p)?.[1]?.toLowerCase() || "other");
    const extra: Record<string, unknown> = { phase };
    if (spawned) {
      const exitM = p.match(/cli\s+exit\s+([^\s,]+)/i);
      const branchM = p.match(/branch\s+([^\s,]+)/i);
      const commitsM = p.match(/([+-]?\d+)\s+commits?\s+vs\s+main/i);
      extra.exitCode = parseExitCode(exitM?.[1]);
      if (branchM) extra.branch = branchM[1];
      if (commitsM) extra.commits = Number(commitsM[1]);
      if (cycleState) cycleState.delegation = { exitCode: extra.exitCode as number | string | null, branch: branchM?.[1], commits: commitsM ? Number(commitsM[1]) : 0 };
    } else {
      const rest = p.replace(/^(skipped|postponed|aborted|failed|refused|cancelled)\s*[:\-—–]?\s*/i, "").trim();
      if (rest) extra.reason = rest;
    }
    events.push(makeEvent("delegation", `Delegation ${p}`, t, currentCycleId, file, lineNo, extra));
  }

  function handleVerify(payload: string, t: string | null, lineNo: number): void {
    const p = payload.trim();
    const verdict = /^pass/i.test(p) ? "pass" : (/^fail/i.test(p) ? "fail" : "unknown");
    const exitM = p.match(/exit\s+(-?\d+)/i);
    const extra: Record<string, unknown> = { verdict };
    if (exitM) extra.exitCode = Number(exitM[1]);
    if (cycleState) cycleState.verify = { verdict, exitCode: exitM ? Number(exitM[1]) : undefined };
    events.push(makeEvent("verify", `Verification ${p || "unknown"}`, t, currentCycleId, file, lineNo, extra));
  }

  function handleMerge(payload: string, t: string | null, lineNo: number): void {
    const p = payload.trim();
    const isOk = /^merged\b/i.test(p) || /^ok\b/i.test(p);
    if (isOk) {
      const hashM = p.match(/([0-9a-f]{7,64})/i);
      const extra: Record<string, unknown> = hashM ? { commit: hashM[1] } : {};
      if (cycleState) cycleState.mergeType = "merge-ok";
      events.push(makeEvent("merge-ok", `Merge ok: ${p}`, t, currentCycleId, file, lineNo, extra));
    } else {
      const rest = p.replace(/^(skipped|refused|failed|conflict)\s*[:\-—–]?\s*/i, "").trim();
      if (cycleState) cycleState.mergeType = "merge-refused";
      events.push(makeEvent("merge-refused", `Merge refused: ${p}`, t, currentCycleId, file, lineNo, rest ? { reason: rest } : {}));
    }
    emitMemoryWrite(t, lineNo);
  }
  function handleMemoryLine(trimmed: string, t: string | null, lineNo: number): boolean {
    const m = trimmed.match(/^-\s+(cyc-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\s*:\s*([A-Za-z][\w-]*)\s*(?:[—–-]\s*(.*))?$/);
    if (!m) return false;
    const targetCycleId = m[1];
    const outcome = m[2];
    const task = (m[3] || "").trim();
    const extra: Record<string, unknown> = { targetCycleId, outcome, ...(task ? { task } : {}) };
    events.push(makeEvent("memory-read", `Delegation memory read: ${targetCycleId}: ${outcome}${task ? ` — ${task}` : ""}`, t, currentCycleId, file, lineNo, extra));
    return true;
  }

  function scanExtras(): Event | null {
    if (!cycleState) return null;
    const ev = ensureScanEvent(currentT, 1);
    return ev || null;
  }

  function handleSelfDirectedLine(trimmed: string): boolean {
    const m = trimmed.match(/^-\s*candidate:\s*(.*)$/i);
    if (!m) return false;
    const ev = scanExtras();
    if (ev) {
      const existing = ev.candidates;
      const cand: CandidatesData = isRecord(existing) ? { ...(existing as CandidatesData) } : {};
      const list = cand.selfDirected || (cand.selfDirected = []);
      if (m[1].trim()) list.push(m[1].trim());
      ev.candidates = cand;
    }
    return true;
  }

  function handleCandidateLine(trimmed: string): boolean {
    if (/^-\s*candidate\s*:/i.test(trimmed)) return handleSelfDirectedLine(trimmed);
    const m = trimmed.match(/^-\s*([^:]+):\s*(.*)$/);
    const ev = scanExtras();
    if (!m) return false;
    if (!ev) return true;
    const key = m[1].trim().toLowerCase().replace(/\s+/g, "-");
    const val = m[2].trim();
    const cand: CandidatesData = isRecord(ev.candidates) ? { ...(ev.candidates as CandidatesData) } : {};
    if (key === "todo") cand.todo = val;
    else if (key === "coverage") cand.coverage = val;
    else if (key === "incomplete-seams") cand.incompleteSeams = val ? val.split(/\s*,\s*/).filter(Boolean) : [];
    else if (key === "stale-worktrees") cand.staleWorktrees = /^\d+$/.test(val) ? Number(val) : val;
    else cand[key] = val;
    ev.candidates = cand;
    return true;
  }
  function handleSonarLine(trimmed: string): boolean {
    const ev = scanExtras();
    if (/^-\s*\[[^\]]+\]/.test(trimmed)) {
      const issue = trimmed.replace(/^-\s*/, "").trim();
      if (ev) {
        const sonar: SonarData = isRecord(ev.sonar) ? { ...(ev.sonar as SonarData) } : {};
        const issues = sonar.issues || (sonar.issues = []);
        issues.push(issue);
        ev.sonar = sonar;
      }
      return true;
    }
    const m = trimmed.match(/^-\s*([^:]+):\s*(.*)$/);
    if (!m) return false;
    if (!ev) return true;
    const key = m[1].trim().toLowerCase().replace(/\s+/g, "-");
    const val = m[2].trim();
    const sonar: SonarData = isRecord(ev.sonar) ? { ...(ev.sonar as SonarData) } : {};
    if (key === "gate") sonar.gate = val;
    else if (key === "open-issues") {
      const num = val.match(/^\d+/);
      sonar.openIssues = num ? Number(num[0]) : val;
      const rest = val.replace(/^\d+\s*[—–-]?\s*/, "").trim();
      if (rest && !/^top:$/i.test(rest)) sonar.openIssuesNote = rest;
    } else if (key === "coverage") sonar.coverage = val;
    else sonar[key] = val;
    ev.sonar = sonar;
    return true;
  }

  function isBalancedJson(s: string): boolean {
    let depth = 0; let inStr = false; let esc = false; let started = false;
    for (const ch of s) {
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; started = true; continue; }
      if (ch === "{" || ch === "[") { depth++; started = true; }
      else if (ch === "}" || ch === "]") { depth--; if (depth <= 0 && started) return true; }
    }
    return false;
  }

  function processLine(rawLine: string, lineNo: number): void {
    const trimmed = rawLine.replace(/\s+$/, "").trim();
    if (!trimmed) return;
    if (/^Built-with\s*:/i.test(trimmed)) return;
    const inlineT = inlineTimestamp(trimmed);
    const t = inlineT ?? currentT ?? fallbackTime;
    const ch = trimmed.match(/^#{2,6}\s+Cycle\s+(cyc-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\s*(?:[—–-]\s*(.*))?$/i);
    if (ch) {
      const headerT = toIso(ch[2] || "") ?? inlineT ?? fallbackTime;
      startCycle(ch[1], headerT, lineNo, (ch[2] || "").trim() || null);
      return;
    }
    if (/^#{1,6}\s+/.test(trimmed) && handleHeading(trimmed)) return;
    if (parseScanLine(trimmed, t, lineNo)) return;
    let m = trimmed.match(/^-\s*git\s+log:\s*(.*)$/i);
    if (m) { parseGitLog(m[1], t, lineNo); return; }
    m = trimmed.match(/^-\s*triage:\s*(.*)$/i);
    if (m) {
      const rest = m[1].trim();
      if (rest.startsWith("{") || rest.startsWith("[")) {
        pendingTriage = { text: rest, line: lineNo, t, cycleId: currentCycleId };
        if (isBalancedJson(rest)) finishPendingTriage(rest);
      } else {
        pushUnparsed(events, { t, cycleId: currentCycleId, raw: trimmed, source: { file, line: lineNo }, reason: "triage payload not JSON" });
      }
      return;
    }
    m = trimmed.match(/^-\s*model:\s*(.*)$/i);
    if (m) {
      const model = stripTimestamps(m[1]);
      if (model) events.push(makeEvent("model-selected", `Model selected: ${model}`, t, currentCycleId, file, lineNo, { model }));
      else pushUnparsed(events, { t, cycleId: currentCycleId, raw: trimmed, source: { file, line: lineNo }, reason: "empty model" });
      return;
    }
    m = trimmed.match(/^-\s*delegation:\s*(.*)$/i);
    if (m) { handleDelegation(m[1], t, lineNo); return; }
    m = trimmed.match(/^delegation\s+(skipped|postponed|aborted|failed|refused|cancelled)\b.*$/i);
    if (m) { handleDelegation(trimmed.replace(/^delegation\s+/i, ""), t, lineNo); return; }
    m = trimmed.match(/^-\s*verification:\s*(.*)$/i);
    if (m) { handleVerify(m[1], t, lineNo); return; }
    m = trimmed.match(/^-\s*merge:\s*(.*)$/i);
    if (m) { handleMerge(m[1], t, lineNo); return; }
    m = trimmed.match(/^-\s*cli\s+tail:\s*(.*)$/i);
    if (m) { events.push(makeEvent("cli-tail", `CLI tail: ${m[1].trim() || "(empty)"}`, t, currentCycleId, file, lineNo)); return; }
    if (section === "candidates" || section === "self-directed") {
      if (handleCandidateLine(trimmed)) return;
    } else if (section === "sonar") {
      if (handleSonarLine(trimmed)) return;
    } else if (section === "delegation-memory") {
      if (handleMemoryLine(trimmed, t, lineNo)) return;
    }
    pushUnparsed(events, { t, cycleId: currentCycleId, raw: trimmed, source: { file, line: lineNo }, reason: "unrecognized line" });
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const pt = pendingTriage as PendingTriage | null;
    if (pt) {
      const nextTrim = rawLine.trim();
      if (/^(?:-\s|#{1,6}\s|Built-with\s*:)/i.test(nextTrim)) {
        finishPendingTriage(pt.text);
      } else {
        pt.text += `\n${rawLine}`;
        if (isBalancedJson(pt.text)) finishPendingTriage(pt.text);
        continue;
      }
    }
    processLine(rawLine, lineNo);
  }
  if (pendingTriage) finishPendingTriage((pendingTriage as PendingTriage).text);
  return events;
}
// === parseOrchestratorLog ==================================================

/**
 * Parse orchestrator stdout containing cycle completion, shift completion,
 * supervisor crash/restart lines, and orphan-recovery blocks.
 */
export function parseOrchestratorLog(text: unknown, options: ParseOptions = {}): Event[] {
  const { file, fallbackTime } = normalizeOptions(options, "orchestrator.log");
  const src = typeof text === "string" ? text : "";
  const lines = src.split(/\r?\n/);
  const events: Event[] = [];
  let lastCompletedCycle: string | null = null;
  const seenOrphanFound = new Set<string>();
  const seenOrphanMerged = new Set<string>();

  function emitFoundFirst(raw: string, branch: string, cid: string | undefined, t: string | null, lineNo: number, observedCycleId: string | null): void {
    if (!branch || seenOrphanFound.has(branch)) return;
    seenOrphanFound.add(branch);
    events.push(makeEvent("orphan-found", raw, t, cid, file, lineNo, { branch, ...(observedCycleId ? { observedCycleId } : {}) }));
  }

  function emitRecovery(payload: string, t: string | null, lineNo: number, observedCycleId: string | null): void {
    const raw = payload.trim();
    if (!raw) return;
    const obs: Record<string, unknown> = observedCycleId ? { observedCycleId } : {};
    let m = raw.match(/failed\s+to\s+merge\s+([^\s:]+)(?:\s*:\s*(.*))?$/i);
    if (m) {
      const branch = m[1];
      const reason = (m[2] || "").trim();
      const cid = branch.match(CYCLE_RE)?.[0];
      emitFoundFirst(raw, branch, cid, t, lineNo, observedCycleId);
      events.push(makeEvent("orphan-refused", raw, t, cid, file, lineNo, { branch, ...(reason ? { reason } : {}), ...obs }));
      return;
    }
    m = raw.match(/deleted\s+merged\s+orphan\s+([^\s,]+)/i);
    if (m) {
      const branch = m[1];
      const cid = branch.match(CYCLE_RE)?.[0];
      emitFoundFirst(raw, branch, cid, t, lineNo, observedCycleId);
      if (!seenOrphanMerged.has(branch)) {
        seenOrphanMerged.add(branch);
        events.push(makeEvent("orphan-merged", raw, t, cid, file, lineNo, { branch, cleanup: "deleted-merged-orphan", ...obs }));
      }
      return;
    }
    m = raw.match(/(successfully\s+merged|merged)\s+([^\s,]+)/i);
    if (m) {
      const branch = m[2];
      const cid = branch.match(CYCLE_RE)?.[0];
      emitFoundFirst(raw, branch, cid, t, lineNo, observedCycleId);
      if (!seenOrphanMerged.has(branch)) {
        seenOrphanMerged.add(branch);
        events.push(makeEvent("orphan-merged", raw, t, cid, file, lineNo, { branch, ...obs }));
      }
      return;
    }
    m = raw.match(/(?:found\s+orphan|orphan\s+found)\s+([^\s,]+)/i);
    if (m) {
      const branch = m[1];
      const cid = branch.match(CYCLE_RE)?.[0];
      emitFoundFirst(raw, branch, cid, t, lineNo, observedCycleId);
      return;
    }
    m = raw.match(/(?:refused|skipped|aborted)\s+(?:(?:to\s+)?merge\s+)?([^\s:]+)(?:\s*:\s*(.*))?/i);
    if (m) {
      const branch = m[1];
      const reason = (m[2] || "").trim();
      const cid = branch.match(CYCLE_RE)?.[0];
      emitFoundFirst(raw, branch, cid, t, lineNo, observedCycleId);
      events.push(makeEvent("orphan-refused", raw, t, cid, file, lineNo, { branch, ...(reason ? { reason } : {}), ...obs }));
      return;
    }
    if (/orphan/i.test(raw)) {
      const cid = raw.match(CYCLE_RE)?.[0];
      emitFoundFirst(raw, cid || raw, cid, t, lineNo, observedCycleId);
      return;
    }
    pushUnparsed(events, { t, cycleId: observedCycleId, raw, source: { file, line: lineNo }, reason: "unrecognized recovery line" });
  }
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.replace(/\s+$/, "").trim();
    if (!trimmed) continue;
    const t = inlineTimestamp(trimmed) ?? fallbackTime;
    const observedCycleId = lastCompletedCycle;
    let m = trimmed.match(/^Orphan\s+recovery\s*:\s*(.*)$/i);
    if (m) {
      const rest = m[1].trim();
      if (rest) emitRecovery(rest.replace(/^-\s*recovery\s*:\s*/i, ""), t, lineNo, observedCycleId);
      continue;
    }
    m = trimmed.match(/^-\s*recovery\s*:\s*(.*)$/i);
    if (m) { emitRecovery(m[1], t, lineNo, observedCycleId); continue; }
    m = trimmed.match(/^Cycle\s+(cyc-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\s+(already\s+completed|completed|complete)\.?$/i);
    if (m) {
      const cycleId = m[1];
      const alreadyCompleted = /^already/i.test(m[2]);
      if (!alreadyCompleted) lastCompletedCycle = cycleId;
      events.push(makeEvent("cycle-complete", trimmed.replace(/\.$/, ""), t, cycleId, file, lineNo, { alreadyCompleted }));
      continue;
    }
    if (/^shift\s+complete\.?$/i.test(trimmed)) {
      events.push(makeEvent("shift-complete", trimmed.replace(/\.$/, ""), t, lastCompletedCycle || undefined, file, lineNo));
      continue;
    }
    const supTag = trimmed.match(/^(?:\S+\s+)?\[SUPERVISOR\]\s*(.*)$/i);
    if (supTag) {
      const msg = supTag[1].trim();
      const exitM = msg.match(/^night-loop\s+exited\s+rc=(-?\d+)\b/i);
      if (exitM) {
        const rc = Number(exitM[1]);
        if (rc !== 0) {
          const sig = SIGNAL_NAMES[rc] || SIGNAL_NAMES[rc & 0x7f];
          const detail = `night-loop exited rc=${rc}${sig ? ` (${sig})` : ""}`;
          events.push(makeEvent("crash", detail, t, undefined, file, lineNo, { exitCode: rc, ...(sig ? { signal: sig } : {}) }));
        }
        continue;
      }
      const launchM = msg.match(/^launching\s+night-loop\s+\(attempt\s+(\d+)\)/i);
      if (launchM) {
        events.push(makeEvent("restart", `supervisor launching night-loop (attempt ${launchM[1]})`, t, undefined, file, lineNo, { attempt: Number(launchM[1]) }));
        continue;
      }
      if (/^start\s+pid=/i.test(msg)) continue;
      if (/^crash detected\b/i.test(msg)) continue;
      if (/^clean exit\b/i.test(msg)) {
        events.push(makeEvent("shift-complete", "supervisor clean exit — shift complete", t, lastCompletedCycle || undefined, file, lineNo));
        continue;
      }
    }
    const isCrash = /\bcrash(?:ed|es|ing)?\b|\bfatal\b|\buncaught\b|\bsegfault\b|\bdied\b|\bkilled\b/i.test(trimmed);
    const isRestart = /\brestart(?:ed|s|ing)?\b|\brestarted\s+after\b/i.test(trimmed);
    if (isCrash || isRestart) {
      const cid = trimmed.match(CYCLE_RE)?.[0];
      if (isCrash) events.push(makeEvent("crash", trimmed, t, cid, file, lineNo));
      if (isRestart) events.push(makeEvent("restart", trimmed, t, cid, file, lineNo));
      continue;
    }
    if (/orphan/i.test(trimmed)) {
      const rest = trimmed.replace(/^orphan(?:\s+recovery)?\s*:\s*/i, "").replace(/^-\s*recovery\s*:\s*/i, "");
      if (rest !== trimmed) emitRecovery(rest, t, lineNo, observedCycleId);
      else emitRecovery(trimmed, t, lineNo, observedCycleId);
      continue;
    }
    pushUnparsed(events, { t, cycleId: observedCycleId || undefined, raw: trimmed, source: { file, line: lineNo }, reason: "unrecognized orchestration line" });
  }
  return events;
}
// === mergeStreams ==========================================================

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) as string;
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(",")}}`;
}

function eventStreamOf(input: unknown): Event[] {
  if (Array.isArray(input)) return input as Event[];
  if (isRecord(input) && Array.isArray(input.events)) return input.events as Event[];
  return [];
}

function dedupeKey(ev: Event): string {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ev)) {
    if (k !== "source" && k !== "t") rest[k] = v;
  }
  return stableStringify(rest);
}

interface RankedEvent {
  ev: Event;
  ms: number;
  order: number;
}

/**
 * Merge event streams into one chronologically sorted, cross-stream
 * deduplicated stream. Events missing `t` borrow the earliest timestamp of a
 * timed event sharing their cycleId or observedCycleId (inputs are not mutated).
 */
export function mergeStreams(...streams: unknown[]): Event[] {
  const normalized = streams.map(eventStreamOf);
  const cycleTimes = new Map<string, { t: string; ms: number }>();
  for (const arr of normalized) {
    for (const raw of arr) {
      if (!raw || typeof raw !== "object") continue;
      const ev = raw as Event;
      const t = toIso(ev.t ?? "");
      if (!t || !ev.cycleId) continue;
      const ms = Date.parse(t);
      const prev = cycleTimes.get(ev.cycleId);
      if (!prev || ms < prev.ms) cycleTimes.set(ev.cycleId, { t, ms });
    }
  }
  const seen = new Map<string, Set<number>>();
  const ranked: RankedEvent[] = [];
  normalized.forEach((arr, streamIndex) => {
    for (const raw of arr) {
      if (!raw || typeof raw !== "object" || typeof raw.type !== "string") continue;
      const ev = raw as Event;
      let t = toIso(ev.t ?? "");
      if (!t) {
        const obsId = ev.observedCycleId;
        const observed = typeof obsId === "string" ? cycleTimes.get(obsId) : null;
        const own = ev.cycleId ? cycleTimes.get(ev.cycleId) : null;
        t = (observed ?? own)?.t ?? null;
      }
      const source: EventSource = isRecord(ev.source)
        ? { file: String(ev.source.file ?? "unknown"), line: Number(ev.source.line ?? 0) }
        : { file: "unknown", line: 0 };
      const hydrated: Event = { ...ev, t, source };
      const key = dedupeKey(hydrated);
      const owners = seen.get(key);
      if (owners && !owners.has(streamIndex)) continue;
      if (owners) owners.add(streamIndex);
      else seen.set(key, new Set([streamIndex]));
      const ms = t ? Date.parse(t) : Number.POSITIVE_INFINITY;
      ranked.push({ ev: hydrated, ms, order: ranked.length });
    }
  });
  ranked.sort((a, b) => {
    if (a.ms !== b.ms) return a.ms < b.ms ? -1 : 1;
    return a.order - b.order;
  });
  return ranked.map((r) => r.ev);
}
// === JSONL round-trip ======================================================

/**
 * Serialize events as newline-delimited JSON. Non-object entries are skipped.
 */
export function toJSONL(events: unknown): string {
  if (!Array.isArray(events)) return "";
  const lines: string[] = [];
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || typeof (ev as Event).type !== "string") continue;
    lines.push(JSON.stringify(ev));
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * Parse JSONL back to events. Invalid lines never throw; they become
 * `unparsed` events so callers can inspect corruption.
 */
export function fromJSONL(text: unknown, options: JSONLParseOptions = {}): Event[] {
  const file = typeof options?.file === "string" && options.file ? options.file : "events.jsonl";
  const src = typeof text === "string" ? text : "";
  const events: Event[] = [];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed) && typeof parsed.type === "string") {
        if (parsed.t === undefined) parsed.t = null;
        if (!parsed.source || typeof parsed.source !== "object") parsed.source = { file, line: i + 1 };
        events.push(parsed as unknown as Event);
      } else {
        pushUnparsed(events, { t: null, raw: line, source: { file, line: i + 1 }, reason: "JSON value is not an event object" });
      }
    } catch {
      pushUnparsed(events, { t: null, raw: line, source: { file, line: i + 1 }, reason: "invalid JSONL line" });
    }
  }
  return events;
}
// === CLI ===================================================================

/**
 * CLI entry point: `node event-stream.ts <shiftlog> [orchestratorlog] [supervisorlog]`.
 * Writes merged events.jsonl in the working directory (override with --out).
 */
export function runCli(argv: unknown = process.argv.slice(2), cwd: string = process.cwd()): number {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const positional: string[] = [];
  let outPath = "events.jsonl";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--out" || a === "-o") {
      if (i + 1 < args.length) outPath = args[++i];
    } else if (a.startsWith("--out=")) {
      outPath = a.slice("--out=".length);
    } else if (a === "--help" || a === "-h") {
      process.stderr.write("Usage: node event-stream.ts <shiftlog> [orchestratorlog] [supervisorlog] [--out events.jsonl]\n");
      return 0;
    } else if (a.startsWith("-")) {
      process.stderr.write(`event-stream: unknown option ${a}\n`);
      return 1;
    } else if (a) {
      positional.push(a);
    }
  }
  if (positional.length === 0) {
    process.stderr.write("Usage: node event-stream.ts <shiftlog> [orchestratorlog] [supervisorlog]\n");
    return 1;
  }
  try {
    const shiftPath = positional[0];
    const shiftEvents = parseShiftLog(readFileSync(shiftPath, "utf8"), { file: basename(shiftPath) });
    const streams: Event[][] = [shiftEvents];
    for (const logPath of positional.slice(1)) {
      streams.push(parseOrchestratorLog(readFileSync(logPath, "utf8"), { file: basename(logPath) }));
    }
    const merged = mergeStreams(...streams);
    writeFileSync(resolve(cwd, outPath), toJSONL(merged), "utf8");
    return 0;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`event-stream: ${message}\n`);
    return 1;
  }
}

const entry = process.argv[1];
const isMain = Boolean(entry) && pathToFileURL(entry).href === import.meta.url;
if (isMain) process.exitCode = runCli();

