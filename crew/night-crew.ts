import { createOmega, createProviderFromModel } from "@future-agi/omega-core";
import type { HandoffRoutePolicy, ModelProvider } from "@future-agi/omega-core";
import { buildCrew } from "./agents.ts";
import { createFixerBuildTool, defaultSpawnImpl } from "./fixer-build.ts";
import { createVerifierTools } from "./verifier-tools.ts";
import {
  FIXER_TO_VERIFIER_PAYLOAD_SCHEMA,
  TRIAGE_TO_FIXER_PAYLOAD_SCHEMA,
} from "./handoff-contract.ts";
import type { CrewHandoffStore } from "./handoff-contract.ts";

/** Result shape of one external command run by the crew's fixer tool. */
export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: unknown;
}

export interface SpawnOptions {
  cwd?: string;
  timeoutMs?: number;
}

/**
 * Single seam for every external command the crew runs (git, the coding CLI,
 * npm). Production uses a synchronous safe-env spawn; tests inject fakes.
 */
export type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => SpawnResult;

export interface NightCrewConfig {
  modelId: string;
  repoRoot: string;
  store: CrewHandoffStore;
  spawnImpl?: SpawnImpl;
  cliCommand?: string;
  cliArgs?: readonly string[];
  worktreeRoot?: string;
  maxBuildMs?: number;
  /**
   * Test seam: register this provider for `modelId` instead of
   * `createProviderFromModel(modelId)`. Its `id` must equal `modelId`.
   */
  provider?: ModelProvider;
}

export interface NightCrewOmega {
  omega: ReturnType<typeof createOmega>;
  store: CrewHandoffStore;
}

export {
  DEFAULT_MAX_BUILD_MS,
  DEFAULT_CLI_ARGS_TEMPLATE,
  VERIFY_TIMEOUT_MS,
  buildDelegationPrompt,
} from "./fixer-build.ts";

/** Route policies for the wired triager -> fixer -> verifier chain. */
export function buildNightCrewHandoffPolicies(): {
  triagerToFixer: HandoffRoutePolicy;
  fixerToVerifier: HandoffRoutePolicy;
} {
  return {
    triagerToFixer: {
      toAgentId: "fixer",
      inputSchema: TRIAGE_TO_FIXER_PAYLOAD_SCHEMA,
      purpose: "delegate a safe, bounded fix to the fixer (coding CLI supervision)",
      requireApproval: true,
      contextMode: "none",
    },
    fixerToVerifier: {
      toAgentId: "verifier",
      inputSchema: FIXER_TO_VERIFIER_PAYLOAD_SCHEMA,
      purpose: "hand a built candidate to the verifier for gate checks",
      requireApproval: true,
      contextMode: "none",
    },
  };
}

/**
 * Assemble the Omega-backed night crew with typed, approval-gated handoffs.
 *
 * The store and build seams are threaded through the factory and closed over
 * by the agents' tools, so `omega.run` needs only the loop's `approveHandoff`
 * authorization callback (plus `maxHandoffs: 2`).
 */
export function createNightCrewOmega(config: NightCrewConfig): NightCrewOmega {
  if (config.provider !== undefined && config.provider.id !== config.modelId) {
    throw new TypeError(
      `Injected provider id "${config.provider.id}" does not match modelId "${config.modelId}"`,
    );
  }

  const policies = buildNightCrewHandoffPolicies();
  const fixerBuildTool = createFixerBuildTool({
    repoRoot: config.repoRoot,
    store: config.store,
    spawn: config.spawnImpl,
    cliCommand: config.cliCommand,
    cliArgs: config.cliArgs,
    worktreeRoot: config.worktreeRoot,
    maxBuildMs: config.maxBuildMs,
  });
  const verifierTools = createVerifierTools({
    repoRoot: config.repoRoot,
    store: config.store,
    spawn: config.spawnImpl ?? defaultSpawnImpl,
  });
  const crew = buildCrew(config.modelId, {
    triagerHandoffPolicies: [policies.triagerToFixer],
    fixerHandoffPolicies: [policies.fixerToVerifier],
    fixerTools: [fixerBuildTool],
    verifierTools,
  });

  const omegaOptions: {
    agents: ReturnType<typeof buildCrew>[keyof ReturnType<typeof buildCrew>][];
    autoTracing: false;
    providers?: ModelProvider[];
  } = {
    agents: Object.values(crew),
    autoTracing: false,
  };

  if (config.provider !== undefined) {
    omegaOptions.providers = [config.provider];
  } else if (config.modelId !== "echo") {
    omegaOptions.providers = [createProviderFromModel(config.modelId)];
  }

  const omega = createOmega(omegaOptions);

  return { omega, store: config.store };
}
