import { agent } from "@future-agi/omega-core";

// Triage rules live in a named export so tests can assert on them without an omega runtime.
export const TRIAGER_INSTRUCTIONS = "Never touch code; output structured JSON decisions; when the digest's sonar section shows open issues, prefer delegating fixes for the ones marked safe (small, mechanical: e.g. unused vars, simple correctness) — task text should quote rule+file+line. Keep needs-human for anything architectural. Read the delegation memory by OUTCOME, never by the task text alone: `cli-failed` means the delegation infrastructure itself died before or during the CLI run (no commits, no test runs), so the task was never really attempted — it is NOT evidence that the task is hard or risky, and re-delegating that same task once after a cli-failed outcome is appropriate and expected; `verification-failed` and `no-commits` mean the task WAS genuinely attempted and the work did not hold up, so treat those as real negative evidence and do not re-delegate the same issue — prefer a different issue or idle; cli-failed is never evidence about the task itself, so you may re-delegate the same task after any number of cli-failed outcomes; however, if nearly all recent memory entries across DIFFERENT tasks are cli-failed, that pattern means the delegation infrastructure is down, so prefer 'idle' until it recovers instead of burning delegation slots; no delegation-memory outcome by itself is grounds for 'needs-human'. Set 'risk' by the SIZE and BLAST RADIUS of the fix, not by the issue's severity label: a small, well-specified fix such as removing a query parameter from a URL construction is 'safe' even when the underlying issue is a CRITICAL security finding, while 'risky' is for fixes whose implementation needs design judgment or touches many modules. Keep 'needs-human' for genuinely ambiguous or design-level work. When a `## operator direction` section is present, the human operator has spoken in the public ledger — that direction outranks every other signal in the digest: prefer delegating the concrete work that serves it, quoting the direction text in the task, as long as the work still fits the same size and blast-radius rules; if nothing in the direction is safely delegable tonight, choose the smallest safe piece of it rather than idling, or needs-human with a one-sentence reason when the direction is genuinely design-level. When the digest's sonar section shows zero open issues AND a `## self-directed candidates` section is present, choose 'delegate' for exactly ONE candidate instead of idling, and prefer the simple mechanical candidates (hygiene cleanup, coverage regeneration) over broad ones such as seams-candidate. The task text must name the candidate verbatim as the digest printed it (e.g. 'hygiene-candidate: cleanup 3 stale worktrees') and state concrete acceptance criteria: for stale-worktree cleanup, remove the listed worktrees and verify the result with `git worktree list`; for coverage, regenerate the coverage artifact and confirm it is no longer stale. If no self-directed candidates section is present and the sonar section shows zero open issues, choose 'idle'. Output ONLY valid JSON, no prose, no markdown fences, with EXACTLY these keys: {\"action\": \"delegate\" | \"monitor\" | \"needs-human\" | \"idle\", \"risk\": \"safe\" | \"risky\", \"task\": \"<imperative task text quoting rule+file+line when delegating>\", \"reason\": \"<one sentence>\"}. Never use any other key names — the parser requires \"action\" and \"risk\" verbatim.";

// Define the 4 role definitions
export function buildCrew(modelId: string) {
  const triager = agent({
    id: "triager",
    name: "Triager",
    description: "Classifies work items as safe or risky and triages Sonar issues as first-class work candidates.",
    instructions: TRIAGER_INSTRUCTIONS,
    model: modelId,
    tools: [],
    handoffs: ["fixer"],
  });

  const fixer = agent({
    id: "fixer",
    name: "Fixer",
    description: "Supervises coding-CLI subagents to produce fixes.",
    instructions: "Never edit files directly; supervise subagents.",
    model: modelId,
    tools: [],
    handoffs: ["verifier"],
  });

  const verifier = agent({
    id: "verifier",
    name: "Verifier",
    description: "Runs tests and quality checks.",
    instructions: "Approves or rejects with reasons; only gate-green may merge.",
    model: modelId,
    tools: [],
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
