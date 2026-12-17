import { describe, it } from "node:test";
import { strictEqual, ok } from "node:assert";
import { join } from "node:path";
import { tmpdir } from "node:os";

// We need a way to mock fetch for testing the probe
// Since we are in a node environment, we can just replace globalThis.fetch
// The probe function uses globalThis.fetch

import * as nightLoop from "./night-loop.ts";

describe("night-loop model probe tests", () => {
  it("postpones when probe returns 429", async () => {
    // Mock fetch
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      status: 429,
      ok: false
    } as any);

    try {
        process.env.GEMINI_API_KEY = "test-key";
        const state = { delegationsUsed: 0 } as any;
        
        // Need to set CODING_CLI_ARGS so it gets a model
        process.env.CODING_CLI_ARGS = JSON.stringify(["--build-base-model", "gemini-3-flash"]);

        const output = await (nightLoop as any).runDelegation("test-cycle", "fix bug", state);
        
        ok(output[0].includes("delegation postponed"), "Should be postponed");
        strictEqual(state.delegationsUsed, 0, "Quota should not be consumed");

    } finally {
        globalThis.fetch = originalFetch;
        delete process.env.GEMINI_API_KEY;
        delete process.env.CODING_CLI_ARGS;
    }
  });

  it("proceeds when probe returns 200", async () => {
    // Mock fetch
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      status: 200,
      ok: true
    } as any);

    try {
        process.env.GEMINI_API_KEY = "test-key";
        process.env.CODING_CLI = "echo"; // Mock binary
        const state = { delegationsUsed: 0 } as any;
        
        process.env.CODING_CLI_ARGS = JSON.stringify(["--build-base-model", "gemini-3-flash"]);

        await (nightLoop as any).runDelegation("test-cycle", "fix bug", state);
        
        strictEqual(state.delegationsUsed, 1, "Quota should be consumed");

    } finally {
        globalThis.fetch = originalFetch;
        delete process.env.GEMINI_API_KEY;
        delete process.env.CODING_CLI_ARGS;
        delete process.env.CODING_CLI;
    }
  });
});
