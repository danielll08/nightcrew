import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, tool, toolStep, defineWorkflow, inputStep, outputStep } from "@future-agi/omega-core";
import { createProviderFromModel } from "@future-agi/omega-core";
import { Journal } from "../core/journal.ts";
import { writeFileSync, readFileSync, renameSync, existsSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join } from "node:path";

const runsDir = join(process.cwd(), "runs");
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
  
  // Also ensure the parent directory is synced, if possible.
  // Not strictly required on all OSs, but good practice for atomic file replaces.
}

const triage = tool({
  name: "triage",
  description: "triage step",
  inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
  annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
  execute: async ({ idempotencyKey }) => {
    const state = getDrillState();
    if (state[idempotencyKey]) return { ok: true, key: idempotencyKey };
    
    // Write state first
    updateDrillState(idempotencyKey);
    // THEN effect
    await new Promise(r => setTimeout(r, 300));
    journal.write("step", `triage completed ${idempotencyKey}`);
    return { ok: true, key: idempotencyKey };
  }
});

const update = tool({
  name: "update",
  description: "update step",
  inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
  annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
  execute: async ({ idempotencyKey }) => {
    const state = getDrillState();
    if (state[idempotencyKey]) return { ok: true, key: idempotencyKey };
    
    updateDrillState(idempotencyKey);
    await new Promise(r => setTimeout(r, 300));
    journal.write("step", `update completed ${idempotencyKey}`);
    return { ok: true, key: idempotencyKey };
  }
});

const testStep = tool({
  name: "test",
  description: "test step",
  inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
  annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
  execute: async ({ idempotencyKey }) => {
    const state = getDrillState();
    if (state[idempotencyKey]) return { ok: true, key: idempotencyKey };
    
    updateDrillState(idempotencyKey);
    await new Promise(r => setTimeout(r, 300));
    journal.write("step", `test completed ${idempotencyKey}`);
    return { ok: true, key: idempotencyKey };
  }
});

const report = tool({
  name: "report",
  description: "report step",
  inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
  annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
  execute: async ({ idempotencyKey }) => {
    const state = getDrillState();
    if (state[idempotencyKey]) return { ok: true, key: idempotencyKey };
    
    updateDrillState(idempotencyKey);
    await new Promise(r => setTimeout(r, 300));
    journal.write("step", `report completed ${idempotencyKey}`);
    return { ok: true, key: idempotencyKey };
  }
});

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
      const state = getDrillState();
      (event.checkpoint as any).drillState = state;
      const tmp = `${checkpointFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(event.checkpoint));
      renameSync(tmp, checkpointFile);
    }
  }
});

const input = { data: "start" };
const savedCheckpoint = existsSync(checkpointFile) ? JSON.parse(readFileSync(checkpointFile, "utf-8")) : undefined;

if (savedCheckpoint) {
  if (savedCheckpoint.drillState) {
    writeFileSync(stateFile, JSON.stringify(savedCheckpoint.drillState));
  }
  runner.resume(workflow, { input }, { checkpoint: savedCheckpoint });
} else {
  runner.run(workflow, { input });
}
