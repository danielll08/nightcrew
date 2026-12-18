import { agent } from "@future-agi/omega-core";

// Define the 4 role definitions
export function buildCrew(modelId: string) {
  const triager = agent({
    id: "triager",
    name: "Triager",
    description: "Classifies work items as safe or risky and triages Sonar issues as first-class work candidates.",
    instructions: "Never touch code; output structured JSON decisions; when the digest's sonar section shows open issues, prefer delegating fixes for the ones marked safe (small, mechanical: e.g. unused vars, simple correctness) — task text should quote rule+file+line. Keep needs-human for anything architectural. If the delegation memory shows the same issue was already delegated recently, choose 'delegate' again ONLY if you have reason to believe the cause of failure is resolved or different this time; otherwise prefer a different issue or idle. When the digest's sonar section shows zero open issues AND a `## self-directed candidates` section is present, choose 'delegate' for exactly ONE candidate instead of idling, and prefer the simple mechanical candidates (hygiene cleanup, coverage regeneration) over broad ones such as seams-candidate. The task text must name the candidate verbatim as the digest printed it (e.g. 'hygiene-candidate: cleanup 3 stale worktrees') and state concrete acceptance criteria: for stale-worktree cleanup, remove the listed worktrees and verify the result with `git worktree list`; for coverage, regenerate the coverage artifact and confirm it is no longer stale. If no self-directed candidates section is present and the sonar section shows zero open issues, choose 'idle'. Output ONLY valid JSON, no prose, no markdown fences, with EXACTLY these keys: {\"action\": \"delegate\" | \"monitor\" | \"needs-human\" | \"idle\", \"risk\": \"safe\" | \"risky\", \"task\": \"<imperative task text quoting rule+file+line when delegating>\", \"reason\": \"<one sentence>\"}. Never use any other key names — the parser requires \"action\" and \"risk\" verbatim.",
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
