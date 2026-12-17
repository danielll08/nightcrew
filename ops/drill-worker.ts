import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, tool, toolStep, defineWorkflow, inputStep, outputStep } from "@future-agi/omega-core";
import { createProviderFromModel } from "@future-agi/omega-core";
import { Journal } from "../core/journal.ts";
import { writeFileSync, readFileSync, renameSync, existsSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join } from "node:path";

export async function performDrill(runsDir: string) {
  const journal = new Journal(runsDir);
  const checkpointFile = join(runsDir, "checkpoint.json");
  const stateFile = join(runsDir, "drill-state.json");

  function getDrillState(): Record<string, boolean> {
    if (!existsSync(stateFile)) return {};
    return JSON.parse(readFileSync(stateFile, "utf-8"));
  }

  function updateDrillState(key: string) {
    const state = getDrillState();
    state[key] = true;
    const data = JSON.stringify(state);
    writeFileSync(stateFile, data);
    const fd = openSync(stateFile, 'r+');
    fsyncSync(fd);
    closeSync(fd);
  }

  const triage = tool({
    name: "triage",
    description: "triage step",
    inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
    annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
    execute: async ({ idempotencyKey }) => {
      const state = getDrillState();
      if (state[idempotencyKey]) return { ok: true, key: idempotencyKey };
      
      await new Promise(r => setTimeout(r, 10)); // Reduced for testing
      updateDrillState(idempotencyKey);
      journal.write("step", `triage completed ${idempotencyKey}`);
      return { ok: true, key: idempotencyKey };
    }
  });

  function createStep(name: string) {
    return tool({
      name,
      description: `${name} step`,
      inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
      annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
      execute: async ({ idempotencyKey }) => {
        const state = getDrillState();
        if (state[idempotencyKey]) return { ok: true, key: idempotencyKey };
        
        await new Promise(r => setTimeout(r, 10)); // Reduced for testing
        updateDrillState(idempotencyKey);
        journal.write("step", `${name} completed ${idempotencyKey}`);
        return { ok: true, key: idempotencyKey };
      }
    });
  }

  const update = createStep("update");
  const testStep = createStep("test");
  const report = createStep("report");

  const { workflow } = defineWorkflow({
    name: "nightshift-drill",
    steps: [
      inputStep("input", { id: "input" }),
      toolStep("triage", triage, { input: { idempotencyKey: "k1" }, annotations: { idempotent: true } }),
      toolStep("update", update, { input: { idempotencyKey: "k2" }, annotations: { idempotent: true } }),
      toolStep("test", testStep, { input: { idempotencyKey: "k3" }, annotations: { idempotent: true } }),
      toolStep("report", report, { input: { idempotencyKey: "k4" }, annotations: { idempotent: true } }),
      outputStep("output", { id: "output" })
    ]
  });

  const tools = new ToolRegistry({ validateInput: true });
  tools.register(triage).register(update).register(testStep).register(report);

  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry().register(createProviderFromModel("echo")) }),
    agents: [],
    onEvent: async (event) => {
      if (event.type === "workflow.checkpointed") {
        const tmp = `${checkpointFile}.tmp`;
        writeFileSync(tmp, JSON.stringify(event.checkpoint));
        renameSync(tmp, checkpointFile);
      }
    }
  });

  const input = { data: "start" };
  const savedCheckpoint = existsSync(checkpointFile) ? JSON.parse(readFileSync(checkpointFile, "utf-8")) : undefined;

  if (savedCheckpoint) {
    await runner.resume(workflow, { input }, { checkpoint: savedCheckpoint });
  } else {
    await runner.run(workflow, { input });
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const runsDir = process.env.NIGHT_RUNS_DIR || join(process.cwd(), "runs");
  performDrill(runsDir).then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}
