import { createOmega, createProviderFromModel, ProviderRegistry, type Provider } from "@future-agi/omega-core";
import { buildCrew } from "./agents.ts";

export function createTeam() {
  // Try passing the model provider string directly or as a registered provider
  const echo = createProviderFromModel("echo") as any;

  const { triager, fixer, verifier, reporter } = buildCrew(echo);

  // Register echo provider for omega runtime
  const registry = new ProviderRegistry();
  registry.register(echo);

  return createOmega({
    providers: [echo],
    agents: [triager, fixer, verifier, reporter],
    spendBudget: { maxRunTokens: 50_000, mode: "block" }
  });
}

export async function runCrewOnce(input: string) {
  const omega = createTeam();
  // Using triager as the entry point
  return await omega.run("triager", input, { maxHandoffs: 2 });
}
