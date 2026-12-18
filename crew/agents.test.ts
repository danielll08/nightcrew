import { test } from "node:test";
import { strict as assert } from "node:assert";

// Imported dynamically so the `tsc --noEmit` program does not flag the `.ts` specifier
// that Node's type stripping requires for the runtime import.
const { TRIAGER_INSTRUCTIONS } = (await import(new URL("./agents.ts", import.meta.url).href)) as {
  TRIAGER_INSTRUCTIONS: string;
};

test("triager instructions: exported and treat cli-failed and verification-failed distinctly", () => {
  assert.equal(typeof TRIAGER_INSTRUCTIONS, "string");
  assert.ok(TRIAGER_INSTRUCTIONS.length > 0, "instructions should not be empty");
  assert.ok(TRIAGER_INSTRUCTIONS.includes("cli-failed"), "instructions must reference `cli-failed`");
  assert.ok(
    TRIAGER_INSTRUCTIONS.includes("verification-failed"),
    "instructions must reference `verification-failed` distinctly from `cli-failed`",
  );
});

test("triager instructions: no deadlocking 'monitor' advice for repeated cli-failed outcomes", () => {
  // Regression: a clause telling the triager to 'monitor' on repeated cli-failed outcomes
  // deadlocked the loop, because 'monitor' never expires even after infrastructure recovers.
  assert.ok(
    !TRIAGER_INSTRUCTIONS.includes("choose 'monitor'"),
    "instructions must not instruct the triager to choose 'monitor'",
  );
  assert.ok(
    TRIAGER_INSTRUCTIONS.includes("re-delegate the same task after any number of cli-failed outcomes"),
    "instructions must allow re-delegating after cli-failed outcomes",
  );
});

test("triager instructions: require the exact JSON keys action and risk", () => {
  assert.ok(TRIAGER_INSTRUCTIONS.includes('"action"'), 'instructions must require the "action" key verbatim');
  assert.ok(TRIAGER_INSTRUCTIONS.includes('"risk"'), 'instructions must require the "risk" key verbatim');
});
