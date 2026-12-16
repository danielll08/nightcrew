import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { tool } from "@future-agi/omega-core";

export async function runCodingCli(task: string, opts: { files_hint?: string } = {}) {
  const profile = createShellSubagentProfile({
    command: process.env.CODING_CLI || "echo",
    inheritEnv: false,
    secretEnv: {}
  });

  const sandbox = new LocalSandbox({
    root: process.cwd(),
    allowedPaths: [process.cwd()]
  });

  const runner = new CommandSubagentRunner();

  const result = await runner.run({
    task,
    profile,
    sandbox
  });
  return { status: "succeeded", output: result.stdout || "" };
}

export const delegateCodeWorkTool = tool({
  id: "delegate_code_work",
  description: "Delegates coding tasks to a shell subagent.",
  parameters: {
    type: "object",
    properties: {
      task: { type: "string" },
      files_hint: { type: "string" }
    },
    required: ["task"]
  },
  execute: async (args) => {
    return runCodingCli(args.task, { files_hint: args.files_hint });
  }
});
