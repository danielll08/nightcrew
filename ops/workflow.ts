import { defineWorkflow, inputStep, toolStep, agentStep, outputStep } from "@future-agi/omega-core";
import { Journal } from "../core/journal.js";

export function createWorkflow(journal: Journal) {
  return defineWorkflow({
    id: "drill-workflow",
    name: "Drill Workflow",
    steps: [
      inputStep(),
      toolStep("step1", "dummy", { execute: async () => { journal.write("step", "step1"); return { ok: true }; } }),
      toolStep("step2", "dummy", { execute: async () => { journal.write("step", "step2"); return { ok: true }; } }),
      outputStep("final", { inputFrom: "nodes.step2.content" })
    ]
  }).workflow;
}
