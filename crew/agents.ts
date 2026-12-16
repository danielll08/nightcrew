import { agent, runAgent, createOmega, createProviderFromModel, type OmegaRuntime } from "@future-agi/omega-core";

// Define the 4 role definitions
export function buildCrew(model: any) {
  const triager = agent({
    id: "triager",
    name: "Triager",
    description: "Classifies work items as safe or risky.",
    instructions: "Never touch code; output structured JSON decisions; when uncertain mark needs-human.",
    model: model.id,
    tools: []
  });

  const fixer = agent({
    id: "fixer",
    name: "Fixer",
    description: "Supervises coding-CLI subagents to produce fixes.",
    instructions: "Never edit files directly; supervise subagents.",
    model: model.id,
    tools: []
  });

  const verifier = agent({
    id: "verifier",
    name: "Verifier",
    description: "Runs tests and quality checks.",
    instructions: "Approves or rejects with reasons; only gate-green may merge.",
    model: model.id,
    tools: []
  });

  const reporter = agent({
    id: "reporter",
    name: "Reporter",
    description: "Composes the morning report.",
    instructions: "Honest about failures.",
    model: model.id,
    tools: []
  });

  return { triager, fixer, verifier, reporter };
}
