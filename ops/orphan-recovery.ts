import { safeSpawnSync } from "./spawn-helper.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, rmSync, mkdirSync } from "node:fs";
import type { State } from "./night-loop.ts";
import { attemptMerge } from "./merge-guard.ts";

const REPO_ROOT = process.cwd();

/**
 * Minimal orphan recovery implementation.
 * Branches are merged if ancestor of main, discarded if tests fail,
 * or merged if tests pass.
 */
export async function recoverOrphanedDelegations(state?: State): Promise<string[]> {
    const logs: string[] = [];
    // Only scan max 3 branches
    if (process.env.NODE_TEST_CONTEXT) return [];
    const stdout = safeSpawnSync("git", ["branch", "--list", "night/cyc-*"], { encoding: "utf-8" }).stdout;
    const branches = (typeof stdout === 'string' ? stdout : "").split("\n")
        .split("\n")
        .map(b => b.trim().replace(/^[\*\+]\s+/, ""))
        .filter(b => b.startsWith("night/"))
        .slice(0, 3);

    for (const branch of branches) {
        const branchName = branch.replace("night/", "");
        
        // 1. Check if merged
        const isMerged = safeSpawnSync("git", ["merge-base", "--is-ancestor", branch, "main"], { cwd: REPO_ROOT }).status === 0;
        if (isMerged) {
            safeSpawnSync("git", ["branch", "-d", branch], { cwd: REPO_ROOT });
            logs.push(`- recovery: deleted merged orphan ${branch}`);
            continue;
        }

        // 2. Check if empty
        const countRes = safeSpawnSync("git", ["rev-list", "--count", `main..${branch}`], { cwd: REPO_ROOT, encoding: "utf-8" });
        const commitCount = Number.parseInt((countRes.stdout || "0").trim());
        if (commitCount === 0) {
            safeSpawnSync("git", ["branch", "-D", branch], { cwd: REPO_ROOT });
            logs.push(`- recovery: discarded empty orphan ${branch}`);
            continue;
        }

        // 3. Try to recover
        const worktreeDir = join(tmpdir(), `nightcrew-wt-recover-${branchName}`);
        try {
            safeSpawnSync("git", ["worktree", "prune"], { cwd: REPO_ROOT });
            if (existsSync(worktreeDir)) rmSync(worktreeDir, { recursive: true, force: true });
            mkdirSync(worktreeDir, { recursive: true });

            safeSpawnSync("git", ["worktree", "add", worktreeDir, branch], { cwd: REPO_ROOT });
            
            // Check tests
            const npmInstall = safeSpawnSync("npm", ["install"], { cwd: worktreeDir });
            const testResult = npmInstall.status === 0 && safeSpawnSync("npm", ["test"], { cwd: worktreeDir }).status === 0;

            if (testResult) {
                const mergeRes = attemptMerge(branchName, worktreeDir, "Recovered orphaned delegation " + branchName, REPO_ROOT);
                if (mergeRes.merged) {
                    logs.push(`- recovery: successfully merged ${branch}`);
                } else {
                    logs.push(`- recovery: failed to merge ${branch}: ${mergeRes.reason || mergeRes.error || "unknown"}`);
                }
            } else {
                logs.push(`- recovery: orphaned delegation ${branch} discarded (tests fail)`);
                safeSpawnSync("git", ["branch", "-D", branch], { cwd: REPO_ROOT });
            }
        } catch (e: any) {
            logs.push(`- recovery: error processing ${branch}: ${e.message}`);
        } finally {
            if (existsSync(worktreeDir)) {
                safeSpawnSync("git", ["worktree", "remove", worktreeDir, "--force"], { cwd: REPO_ROOT });
                rmSync(worktreeDir, { recursive: true, force: true });
            }
        }
    }
    return logs;
}
