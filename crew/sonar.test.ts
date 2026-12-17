import { test } from "node:test";
import assert from "node:assert";
import { parseOpenIssues } from "../crew/sonar.ts";

test("parseOpenIssues correctly parses simplified rows from fixture", () => {
  const fixture = {
    issues: [
      {
        key: "AX123",
        rule: "typescript:S100",
        message: "Fix naming",
        severity: "MAJOR",
        component: "danielll08_nightcrew:core/index.ts",
        line: 15
      },
      {
        key: "AX124",
        rule: "typescript:S106",
        message: "Remove console.log",
        severity: "MINOR",
        component: "danielll08_nightcrew:crew/agents.ts",
        line: 42
      }
    ]
  };

  const parsed = parseOpenIssues(fixture);
  assert.strictEqual(parsed.length, 2);
  assert.strictEqual(parsed[0].key, "AX123");
  assert.strictEqual(parsed[0].rule, "typescript:S100");
  assert.strictEqual(parsed[0].severity, "MAJOR");
  assert.strictEqual(parsed[0].file, "core/index.ts");
  assert.strictEqual(parsed[0].line, 15);
  assert.strictEqual(parsed[1].file, "crew/agents.ts");
});
