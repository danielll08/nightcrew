import { 
  SqliteDurableRunStore, 
  DurableRunController, 
  DurableRunWorker, 
  OmegaRuntime, 
  ProviderRegistry 
} from "@future-agi/omega-core";
import { mkdir } from "node:fs/promises";

export async function runAgentDurable(agentSpec: any, input: string, workKey: string) {
  await mkdir(".omega", { recursive: true });
  const store = await SqliteDurableRunStore.open(".omega/runs.sqlite");
  
  const registry = new ProviderRegistry();
  // Simplified for this demo
  
  const runtime = new OmegaRuntime({ 
    providers: registry, 
    tools: [], 
    autoTracing: false 
  } as any);

  const controller = new DurableRunController({ 
    runtime, 
    store, 
    leaseTtlMs: 120_000, 
    heartbeatIntervalMs: 5_000 
  });

  await controller.submitIfAbsent(
    agentSpec, 
    { input }, 
    (records) => records.some(r => r.metadata?.workKey === workKey), 
    { metadata: { workKey } }
  );

  const worker = new DurableRunWorker({ 
    controller, 
    workerId: "nightshift-1", 
    maxRuns: 1, 
    idleTimeoutMs: 0, 
    pollIntervalMs: 1_000, 
    recoverStaleAfterMs: 300_000 
  });
  
  await worker.run();
}
