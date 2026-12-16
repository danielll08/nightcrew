import { createOmega, agent, createProviderFromModel } from "@future-agi/omega-core";
import { buildCrew } from "./agents.ts";

export function createTeam(modelId = "echo") {
  const agents = Object.values(buildCrew(modelId));
  const omegaOptions: any = {
    agents,
    autoTracing: false,
  };

  if (modelId !== "echo") {
    omegaOptions.providers = [createProviderFromModel(modelId)];
  }

  return createOmega(omegaOptions);
}

export async function runCrewOnce(input: string, modelId = "echo") {
  const omega = createTeam(modelId);
  // Using triager as the entry point
  return await omega.run("triager", input, { maxHandoffs: 2 });
}
