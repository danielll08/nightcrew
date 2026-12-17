import { safeSpawnSync } from "./spawn-helper.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { attemptMerge } from "./merge-guard.ts";
import { type State } from "./night-loop.ts";

export async function recoverOrphanedDelegations(state: State): Promise<string[]> {
  const REPO_ROOT = process.env.REPO_ROOT || process.cwd();
  const logLines: string[] = [];
  const branchesOutput = safeSpawnSync("git", ["branch", "--list", "night/cyc-*", "--format", "%(refname:short)"], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "";
  const branches = branchesOutput.split("\n").filter(Boolean).slice(0, 3);

  for (const branch of branches) {
    const isMerged = safeSpawnSync("git", ["merge-base", "--is-ancestor", branch, "main"], { cwd: REPO_ROOT }).status === 0;
    if (isMerged) {
      safeSpawnSync("git", ["branch", "-D", branch], { cwd: REPO_ROOT });
      logLines.push(`- recovery: cleaned merged branch ${branch}`);
      continue;
    }

    const count = parseInt((safeSpawnSync("git", ["rev-list", "--count", "main.." + branch], { cwd: REPO_ROOT, encoding: "utf-8" }).stdout || "0").trim());
    if (count === 0) {
      safeSpawnSync("git", ["branch", "-D", branch], { cwd: REPO_ROOT });
      logLines.push(`- recovery: discarded empty orphan ${branch}`);
      continue;
    }

    const worktreeDir = join(tmpdir(), `nightcrew-recover-${branch.replace("/", "-")}-${Date.now()}`);
    try {
      safeSpawnSync("git", ["worktree", "add", worktreeDir, branch], { cwd: REPO_ROOT });

      if (!existsSync(join(worktreeDir, "node_modules"))) {
          safeSpawnSync("npm", ["install"], { cwd: worktreeDir });
      }

      const testResult = safeSpawnSync("npm", ["test"], { cwd: worktreeDir, timeout: 300000 });
      
      if (testResult.status === 0) {
        const cycleId = branch.replace("night/", "");
        const mergeRes = attemptMerge(cycleId, worktreeDir, `Recovered orphaned delegation ${branch}`, REPO_ROOT);
        if (mergeRes.merged) {
            logLines.push(`- recovery: orphaned delegation ${branch} merged ${mergeRes.hash}`);
            if (!state.delegationHistory) state.delegationHistory = [];
            state.delegationHistory.push({ cycleId, task: `Recovered ${branch}`, outcome: "merged", recovered: true } as any);
        } else {
            logLines.push(`- recovery: orphaned delegation ${branch} merge refused (${mergeRes.reason || mergeRes.error || "unknown"})`);
        }
      } else {
        logLines.push(`- recovery: orphaned delegation ${branch} discarded (tests fail)`);
        safeSpawnSync("git", ["branch", "-D", branch], { cwd: REPO_ROOT });
      }
    } finally {
        safeSpawnSync("git", ["worktree", "remove", "--force", worktreeDir], { cwd: REPO_ROOT });
    }
  }
  return logLines;
}
