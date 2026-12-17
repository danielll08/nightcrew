import { describe, it, before, after } from "node:test";
import assert from "node:assert";

import { join } from "node:path";
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { safeSpawnSync } from "./spawn-helper.ts";
import { recoverOrphanedDelegations } from "./orphan-recovery.ts";
import { type State } from "./night-loop.ts";

const BASE_REPO = mkdtempSync(join(tmpdir(), "orphan-test-"));
console.log("BASE_REPO:", BASE_REPO);
// Use a local path for the test execution. 
// Note: This test runs in the node process. It spawns git.
// We need to make sure the environment is clean.

before(() => {
    safeSpawnSync("git", ["init"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["config", "user.email", "test@example.com"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["config", "user.name", "test"], { cwd: BASE_REPO });
    writeFileSync(join(BASE_REPO, "package.json"), JSON.stringify({ name: "test", scripts: { test: "exit 0" } }));
    safeSpawnSync("git", ["add", "."], { cwd: BASE_REPO });
    safeSpawnSync("git", ["commit", "-m", "init"], { cwd: BASE_REPO });
});

after(() => {
    rmSync(BASE_REPO, { recursive: true, force: true });
});

it("orphan recovery", async () => {
    const state: State = { lastCycleAt: null, cycleSeq: 0, shiftStartedAt: new Date().toISOString(), delegationsUsed: 0, delegationHistory: [] };

    // (a) orphan branch passes
    safeSpawnSync("git", ["checkout", "main"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["checkout", "-b", "night/cyc-pass"], { cwd: BASE_REPO });
    writeFileSync(join(BASE_REPO, "new.txt"), "pass");
    safeSpawnSync("git", ["add", "."], { cwd: BASE_REPO });
    safeSpawnSync("git", ["commit", "-m", "pass"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["checkout", "main"], { cwd: BASE_REPO });
    
    // (b) orphan branch fails
    safeSpawnSync("git", ["checkout", "main"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["checkout", "-b", "night/cyc-fail"], { cwd: BASE_REPO });
    writeFileSync(join(BASE_REPO, "package.json"), JSON.stringify({ name: "test", scripts: { test: "exit 1" } }));
    safeSpawnSync("git", ["add", "."], { cwd: BASE_REPO });
    safeSpawnSync("git", ["commit", "-m", "fail"], { cwd: BASE_REPO });

    // (c) already merged
    safeSpawnSync("git", ["checkout", "main"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["checkout", "-b", "night/cyc-merged"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["commit", "--allow-empty", "-m", "merged"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["checkout", "main"], { cwd: BASE_REPO });
    safeSpawnSync("git", ["merge", "night/cyc-merged"], { cwd: BASE_REPO });

    // We must temporarily override REPO_ROOT for the recovery function
    // But orphan-recovery.ts uses REPO_ROOT = process.cwd()
    // A quick hack: change process.cwd() temporarily
    const originalCwd = process.cwd();
    process.chdir(BASE_REPO);
    
    try {
        const logs = await recoverOrphanedDelegations(state);
        
        console.log("Logs:", logs);
        
        assert.ok(logs.some(l => l.includes("orphaned delegation night/cyc-pass merged")), "pass branch should be merged");
        assert.ok(logs.some(l => l.includes("orphaned delegation night/cyc-fail discarded (tests fail)")), "fail branch should be discarded");
        assert.ok(logs.some(l => l.includes("cleaned merged branch night/cyc-merged")), "merged branch should be cleaned");
    } finally {
        process.chdir(originalCwd);
    }
});
