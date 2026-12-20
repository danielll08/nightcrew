import { agent } from "@future-agi/omega-core";
import type { HandoffRoutePolicy, OmegaAgentTool } from "@future-agi/omega-core";

// Triage rules live in a named export so tests can assert on them without an omega runtime.
export const TRIAGER_INSTRUCTIONS = "Never touch code; output structured JSON decisions; when the digest's sonar section shows open issues, prefer delegating fixes for the ones marked safe (small, mechanical: e.g. unused vars, simple correctness) — task text should quote rule+file+line. Keep needs-human for anything architectural. Read the delegation memory by OUTCOME, never by the task text alone: `cli-failed` means the delegation infrastructure itself died before or during the CLI run (no commits, no test runs), so the task was never really attempted — it is NOT evidence that the task is hard or risky, and re-delegating that same task once after a cli-failed outcome is appropriate and expected; `verification-failed` and `no-commits` mean the task WAS genuinely attempted and the work did not hold up, so treat those as real negative evidence and do not re-delegate the same issue — prefer a different issue or idle; cli-failed is never evidence about the task itself, so you may re-delegate the same task after any number of cli-failed outcomes; however, if nearly all recent memory entries across DIFFERENT tasks are cli-failed, that pattern means the delegation infrastructure is down, so prefer 'idle' until it recovers instead of burning delegation slots; no delegation-memory outcome by itself is grounds for 'needs-human'. Set 'risk' by the SIZE and BLAST RADIUS of the fix, not by the issue's severity label: a small, well-specified fix such as removing a query parameter from a URL construction is 'safe' even when the underlying issue is a CRITICAL security finding, while 'risky' is for fixes whose implementation needs design judgment or touches many modules. Keep 'needs-human' for genuinely ambiguous or design-level work. When a `## operator direction` section is present, the human operator has spoken in the public ledger — that direction outranks every other signal in the digest: prefer delegating the concrete work that serves it, quoting the direction text in the task, as long as the work still fits the same size and blast-radius rules; if nothing in the direction is safely delegable tonight, choose the smallest safe piece of it rather than idling, or needs-human with a one-sentence reason when the direction is genuinely design-level. When the digest's sonar section shows zero open issues AND a `## self-directed candidates` section is present, choose 'delegate' for exactly ONE candidate instead of idling, and prefer the simple mechanical candidates (hygiene cleanup, coverage regeneration) over broad ones such as seams-candidate. The task text must name the candidate verbatim as the digest printed it (e.g. 'hygiene-candidate: cleanup 3 stale worktrees') and state concrete acceptance criteria: for stale-worktree cleanup, remove the listed worktrees and verify the result with `git worktree list`; for coverage, regenerate the coverage artifact and confirm it is no longer stale. If no self-directed candidates section is present and the sonar section shows zero open issues, choose 'idle'. Output ONLY valid JSON, no prose, no markdown fences, with EXACTLY these keys: {\"action\": \"delegate\" | \"monitor\" | \"needs-human\" | \"idle\", \"risk\": \"safe\" | \"risky\", \"task\": \"<imperative task text quoting rule+file+line when delegating>\", \"reason\": \"<one sentence>\"}. Never use any other key names — the parser requires \"action\" and \"risk\" verbatim.";

export const FIXER_INSTRUCTIONS = "You are the night shift Fixer. Never edit repository files directly; you supervise the coding CLI through your `spawn_coding_cli` tool. You are reached by a handoff from the Triager whose user turn carries `Handoff payload: <JSON>`. That payload is validated against the handoff contract and its fields are the only task authority: copy `cycleId`, `task`, and `baseSha` verbatim into the `spawn_coding_cli` tool call, never invent or edit them. The tool returns a validated FixerBuildReceipt that is also stored in the authoritative handoff store: `built` (commits exist and `npm test` passed) is the ONLY status that authorizes handing the candidate to the Verifier with `candidateSha` from the receipt; `verification-failed` (commits exist but tests failed), `cli-failed` (CLI/infrastructure error), `no-commits` (CLI ran but committed nothing), and `worktree-failed` are terminal failures that must be reported plainly, never routed onward. Your prose is not authority; the receipt is.";

export const VERIFIER_INSTRUCTIONS = "You are the night shift Verifier, the terminal agent of the triager -> fixer -> verifier chain. Never edit files and never route onward. You are reached by a handoff from the Fixer whose user turn carries `Handoff payload: <JSON>` with the cycle, branch, base SHA, and candidate SHA. Verify against authoritative receipt state in the handoff store, never against prose: (1) call `read_handoff_store` with the payload's `cycleId` to read the DelegationWorkOrder, FixerBuildReceipt, and VerifierReceipt; (2) call `check_candidate_sha` with `cycleId`, `baseSha`, and `candidateSha` from the payload to re-check the candidate with read-only git queries; (3) call `check_diff_scope` with `baseSha` and `candidateSha` from the payload to read the read-only diff-scope evidence (`git diff --shortstat` and `git diff --name-only`: files changed, insertions/deletions, and the bounded changed-file list); (4) call `record_verifier_receipt` with the typed receipt, recording checks for work-order consistency, build-receipt honesty, candidate SHA presence/ancestry, and scope where the scope check records what the diff-scope evidence shows (files touched and diff size) and notes whether it is consistent with the delegated task; do not claim a binary pass/fail the evidence cannot support, and if the changed-file list was truncated, say so. Approve only when the work order matches the payload, the build receipt is `built` with the same branch/baseSha/candidateSha, the candidate SHA checks pass, and the observed diff-scope evidence is consistent with the work order's task; otherwise reject with a non-empty reason. Once stored, your receipt seals the cycle immutably. The stored receipt is authority; your final reply is only the summary JSON decision matching the verifier decision schema.";

export interface BuildCrewOptions {
  triagerHandoffPolicies?: readonly HandoffRoutePolicy[];
  fixerHandoffPolicies?: readonly HandoffRoutePolicy[];
  fixerTools?: readonly OmegaAgentTool[];
  verifierTools?: readonly OmegaAgentTool[];
}

// Define the 4 role definitions
export function buildCrew(modelId: string, options: BuildCrewOptions = {}) {
  const triager = agent({
    id: "triager",
    name: "Triager",
    description: "Classifies work items as safe or risky and triages Sonar issues as first-class work candidates.",
    instructions: TRIAGER_INSTRUCTIONS,
    model: modelId,
    tools: [],
    handoffs: ["fixer"],
    ...(options.triagerHandoffPolicies !== undefined
      ? { handoffPolicies: [...options.triagerHandoffPolicies] }
      : {}),
  });

  const fixer = agent({
    id: "fixer",
    name: "Fixer",
    description: "Supervises coding-CLI subagents to produce fixes.",
    instructions: FIXER_INSTRUCTIONS,
    model: modelId,
    tools: [...(options.fixerTools ?? [])],
    handoffs: ["verifier"],
    ...(options.fixerHandoffPolicies !== undefined
      ? { handoffPolicies: [...options.fixerHandoffPolicies] }
      : {}),
  });

  const verifier = agent({
    id: "verifier",
    name: "Verifier",
    description: "Runs tests and quality checks.",
    instructions: VERIFIER_INSTRUCTIONS,
    model: modelId,
    tools: [...(options.verifierTools ?? [])],
  });

  const reporter = agent({
    id: "reporter",
    name: "Reporter",
    description: "Composes the morning report.",
    instructions: "Honest about failures.",
    model: modelId,
    tools: [],
  });

  return { triager, fixer, verifier, reporter };
}
