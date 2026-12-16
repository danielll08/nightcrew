import { createOmega } from "@future-agi/omega-core";
import { buildCrew } from "./agents.ts";

export function createTeam() {
  const modelId = "echo";

  const { triager, fixer, verifier, reporter } = buildCrew(modelId);

  return createOmega({
    agents: [triager, fixer, verifier, reporter],
    autoTracing: false,
    handoffPolicies: [
      {
        toAgentId: "fixer",
        contextMode: "last",
        budget: { maxModelCalls: 8, maxToolCalls: 20, maxDurationMs: 600000 },
      },
      {
        toAgentId: "verifier",
        contextMode: "last",
        budget: { maxModelCalls: 8, maxToolCalls: 20, maxDurationMs: 600000 },
      },
    ],
  });
}

export async function runCrewOnce(input: string) {
  const omega = createTeam();
  // Using triager as the entry point
  return await omega.run("triager", input, { maxHandoffs: 2 });
}
