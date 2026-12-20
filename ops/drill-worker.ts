import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, tool, toolStep, defineWorkflow, inputStep, outputStep } from "@future-agi/omega-core";
import { createProviderFromModel } from "@future-agi/omega-core";
import { Journal } from "../core/journal.ts";
import { writeFileSync, readFileSync, renameSync, existsSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const K3_GATE_ENV = "NIGHT_DRILL_K3_GATE_FILE";
const K3_WAIT_MESSAGE = "waiting test k3 for go-ahead";
const K3_GATE_TIMEOUT_MS = 60000;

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

  // Deterministic crash point: when the parent supplies a gate file, k3 announces
  // that it is waiting for the kill and blocks until the parent creates the gate.
  // The parent creates the gate only after SIGKILL, so the crash always lands while
  // k3 is genuinely mid-workflow and can never race ahead to complete the run.
  async function waitForK3GoAhead() {
    const gateFile = process.env[K3_GATE_ENV];
    if (!gateFile) return;
    journal.write("step", K3_WAIT_MESSAGE);
    const deadline = Date.now() + K3_GATE_TIMEOUT_MS;
    while (!existsSync(gateFile)) {
      if (Date.now() > deadline) {
        throw new Error(`DRILL GATE TIMEOUT: k3 waited ${K3_GATE_TIMEOUT_MS / 1000}s for parent go-ahead`);
      }
      await new Promise(r => setTimeout(r, 10));
    }
  }

  function createStep(name: string) {
    return tool({
      name,
      description: `${name} step`,
      inputSchema: { type: "object", properties: { idempotencyKey: { type: "string" } }, required: ["idempotencyKey"] },
      annotations: { idempotent: true, idempotencyKeyArgument: "idempotencyKey" },
      execute: async ({ idempotencyKey }) => {
        // Narrative evidence only: attempts and guard hits show re-executions on resume.
        journal.write("step", `attempt ${name} ${idempotencyKey}`);
        const state = getDrillState();
        if (state[idempotencyKey]) {
          journal.write("step", `guard hit ${name} ${idempotencyKey}`);
          return { ok: true, key: idempotencyKey };
        }
        if (idempotencyKey === "k3") await waitForK3GoAhead();

        await new Promise(r => setTimeout(r, 10)); // Reduced for testing
        updateDrillState(idempotencyKey);
        journal.write("step", `${name} completed ${idempotencyKey}`);
        return { ok: true, key: idempotencyKey };
      }
    });
  }

  const triage = createStep("triage");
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

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runsDir = process.env.NIGHT_RUNS_DIR || join(process.cwd(), "runs");
  performDrill(runsDir).then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}
