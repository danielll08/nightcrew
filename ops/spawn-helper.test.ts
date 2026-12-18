import { describe, it } from "node:test";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { realpathSync } from "node:fs";
import { strict as assert } from "node:assert";
import { safeSpawn, safeSpawnSync } from "./spawn-helper.ts";

describe("spawn-helper", () => {
  it("executes echo command and returns output", () => {
    const res = safeSpawnSync("node", ["-v"], { encoding: "utf-8" });
    assert.equal(res.status, 0);
    assert.ok(res.stdout.startsWith("v"), `Should start with v, got ${res.stdout}`);
  });

  it("sanitizes environment variables", () => {
    process.env.TMPDIR = "/tmp/should-not-be-there";
    process.env.UNWANTED = "unwanted-value";
    process.env.NIGHT_SHIFT_HOURS = "12";

    const result = safeSpawnSync("env", [], { encoding: "utf-8" });
    const output = result.stdout as string;

    assert.ok(output.includes("PATH=/usr/local/bin:/usr/bin:/bin"), `PATH is ${output.match(/PATH=([^\n]+)/)?.[1]}`);
    assert.ok(!output.includes("TMPDIR="), "TMPDIR should not be passed through");
    assert.ok(!output.includes("UNWANTED="), "UNWANTED should not be passed through");
    assert.ok(output.includes("NIGHT_SHIFT_HOURS=12"), "NIGHT_SHIFT_HOURS should be present");
  });

  it("passes the chosen working directory and explicit overrides to an async worker", async () => {
    const cwd = tmpdir();
    const child = safeSpawn(process.execPath, [
      "-p",
      "JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD, marker: process.env.NIGHTCREW_TEST_MARKER })",
    ], { cwd, stdio: ["ignore", "pipe", "pipe"], env: { NIGHTCREW_TEST_MARKER: "worker" } });

    let stdout = "";
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    const [code, signal] = await once(child, "close");
    assert.equal(code, 0);
    assert.equal(signal, null);
    assert.deepEqual(JSON.parse(stdout), { cwd: realpathSync(cwd), pwd: cwd, marker: "worker" });
  });
});
