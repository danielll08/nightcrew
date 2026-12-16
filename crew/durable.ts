import {
  SqliteDurableRunStore,
  DurableRunController,
  DurableRunWorker,
  OmegaRuntime,
} from "@future-agi/omega-core";
import { mkdir } from "node:fs/promises";

export async function runAgentDurable(agentSpec: any, input: string, workKey: string) {
  await mkdir(".omega", { recursive: true });
  const store = await SqliteDurableRunStore.open(".omega/runs.sqlite");
  try {
    await store.transaction(async () => {
      await store.raw('CREATE TABLE IF NOT EXISTS omega_durable_runs (agent_id TEXT)');
    });
  } catch (e) {}

  const runtime = new OmegaRuntime({
    autoTracing: false,
  });

  const controller = new DurableRunController({
    runtime,
    store,
    leaseTtlMs: 120_000,
    heartbeatIntervalMs: 5_000,
  });

  await controller.submitIfAbsent(
    { ...agentSpec, agentId: agentSpec.id },
    { input },
    (records) => records.some((r: any) => r.metadata?.workKey === workKey),
    { 
      agentId: agentSpec.id,
      metadata: { workKey }
    }
  );

  const worker = new DurableRunWorker({
    controller,
    workerId: "nightshift-1",
    maxRuns: 1,
    idleTimeoutMs: 0,
    pollIntervalMs: 1_000,
    recoverStaleAfterMs: 300_000,
  });

  await worker.run();
}
