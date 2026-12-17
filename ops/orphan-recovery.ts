import { safeSpawnSync } from "./spawn-helper.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, rmSync } from "node:fs";
import { attemptMerge } from "./merge-guard.ts";
import { type State } from "./night-loop.ts";

const process.cwd() = process.env.TEST_process.cwd() || process.cwd();

export async function recoverOrphanedDelegations(state: State): Promise<string[]> {
  const logLines: string[] = [];
  const branchesOutput = safeSpawnSync("git", ["branch", "--list", "night/cyc-*", "--format", "%(refname:short)"], { cwd: process.cwd(), encoding: "utf-8" }).stdout || "";
  console.log("Branches found:", branchesOutput); const branches = branchesOutput.split("\n").filter(Boolean).slice(0, 3);

  for (const branch of branches) {
    // Check if merged
    const isMerged = safeSpawnSync("git", ["merge-base", "--is-ancestor", branch, "main"], { cwd: process.cwd() }).status === 0;
    if (isMerged) {
      safeSpawnSync("git", ["branch", "-D", branch], { cwd: process.cwd() });
      logLines.push(`- recovery: cleaned merged branch ${branch}`);
      continue;
    }

    // Check commits count
    const count = parseInt((safeSpawnSync("git", ["rev-list", "--count", "main..." + branch], { cwd: process.cwd(), encoding: "utf-8" }).stdout || "0").trim());
    if (count === 0) {
      safeSpawnSync("git", ["branch", "-D", branch], { cwd: process.cwd() });
      logLines.push(`- recovery: discarded empty orphan ${branch}`);
      continue;
    }

    // Create worktree
    const worktreeDir = join(tmpdir(), `nightcrew-recover-${branch.replace("/", "-")}-${Date.now()}`);
    try {
      safeSpawnSync("git", ["worktree", "add", worktreeDir, branch], { cwd: process.cwd() });

      // Ensure deps
      if (!existsSync(join(worktreeDir, "node_modules"))) {
          safeSpawnSync("npm", ["install"], { cwd: worktreeDir });
      }

      // Run tests
      const testResult = safeSpawnSync("npm", ["test"], { cwd: worktreeDir, timeout: 300000 });
      
      if (testResult.status === 0) {
        const cycleId = branch.replace("night/", "");
        // We need to pass the repoRoot for attemptMerge to find the git repo correctly
        const mergeRes = attemptMerge(cycleId, worktreeDir, `Recovered orphaned delegation ${branch}`, process.cwd());
        if (mergeRes.merged) {
            logLines.push(`- recovery: orphaned delegation ${branch} merged ${mergeRes.hash}`);
            if (!state.delegationHistory) state.delegationHistory = [];
            state.delegationHistory.push({ cycleId, task: `Recovered ${branch}`, outcome: "merged" });
        } else {
            logLines.push(`- recovery: orphaned delegation ${branch} merge refused (${mergeRes.reason || mergeRes.error || "unknown"})`);
        }
      } else {
        logLines.push(`- recovery: orphaned delegation ${branch} discarded (tests fail)`);
        safeSpawnSync("git", ["branch", "-D", branch], { cwd: process.cwd() });
      }
    } finally {
        safeSpawnSync("git", ["worktree", "remove", "--force", worktreeDir], { cwd: process.cwd() });
    }
  }
  return logLines;
}
