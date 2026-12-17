import { safeSpawnSync } from "./spawn-helper.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = process.cwd();

export interface MergeResult {
  merged: boolean;
  reason?: string;
  error?: string;
  hash?: string;
}

export function attemptMerge(cycleId: string, worktreeDir: string, task: string, repoRoot: string = REPO_ROOT): MergeResult {
  const branchName = `night/${cycleId}`;

  // Guard 1: Verification in the worktree passed (npm test exit 0, or deps-missing deferral does NOT count as pass)
  const hasNodeModules = existsSync(join(worktreeDir, "node_modules"));
  if (!hasNodeModules) {
    return { merged: false, reason: "verification failed: worktree deps not installed (node_modules missing)" };
  }
  const testRes = safeSpawnSync("npm", ["test"], { cwd: worktreeDir, timeout: 300000 });
  if (testRes.status !== 0) {
    return { merged: false, reason: `verification failed: npm test exit ${testRes.status}` };
  }

  // Guard 2: Diff size small: total changed lines across branch diff vs main <= 60
  const shortstatRes = safeSpawnSync("git", ["diff", "--shortstat", `main...${branchName}`], { cwd: repoRoot, encoding: "utf-8" });
  const shortstatOutput = shortstatRes.stdout.trim();
  // e.g. "2 files changed, 5 insertions(+), 5 deletions(-)" or similar
  let totalChangedLines = 0;
  if (shortstatOutput) {
    const insertionsMatch = shortstatOutput.match(/(\d+)\s+insertion/);
    const deletionsMatch = shortstatOutput.match(/(\d+)\s+deletion/);
    const insertions = insertionsMatch ? Number.parseInt(insertionsMatch[1], 10) : 0;
    const deletions = deletionsMatch ? Number.parseInt(deletionsMatch[1], 10) : 0;
    totalChangedLines = insertions + deletions;
  }
  if (totalChangedLines > 60) {
    return { merged: false, reason: `oversized diff: ${totalChangedLines} changed lines (limit 60)` };
  }

  // Guard 3: Branch does not touch runs/, .github/, or package-lock.json paths
  const nameOnlyRes = safeSpawnSync("git", ["diff", "--name-only", `main...${branchName}`], { cwd: repoRoot, encoding: "utf-8" });
  const changedFiles = nameOnlyRes.stdout.trim().split("\n").filter(Boolean);
  for (const file of changedFiles) {
    if (file.startsWith("runs/") || file.startsWith(".github/") || file === "package-lock.json") {
      return { merged: false, reason: `restricted path touched: ${file}` };
    }
  }

  // Guard 4 & 5: Attempt git merge --no-commit --no-ff
  const mergeRes = safeSpawnSync("git", ["merge", "--no-commit", "--no-ff", branchName], { cwd: repoRoot, encoding: "utf-8" });
  if (mergeRes.status !== 0) {
    safeSpawnSync("git", ["merge", "--abort"], { cwd: repoRoot });
    return { merged: false, reason: "merge conflict" };
  }

  // Clean merge: commit with message
  const commitMsg = `merge(night-run): ${cycleId} delegation — ${task.slice(0, 50)}`;
  const commitRes = safeSpawnSync("git", [
    "-c", "user.name=nightcrew-bot",
    "-c", "user.email=nightcrew-bot@localhost",
    "commit",
    "-m", commitMsg,
    "-m", "Built-with: Tirion"
  ], { cwd: repoRoot, encoding: "utf-8" });

  if (commitRes.status !== 0) {
    safeSpawnSync("git", ["merge", "--abort"], { cwd: repoRoot });
    return { merged: false, error: `commit failed: ${commitRes.stderr || commitRes.stdout}` };
  }

  const headHashRes = safeSpawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf-8" });
  const hash = headHashRes.stdout.trim();

  // Cleanup worktree and branch
  safeSpawnSync("git", ["worktree", "remove", "--force", worktreeDir], { cwd: repoRoot });
  safeSpawnSync("git", ["branch", "-d", branchName], { cwd: repoRoot });

  return { merged: true, hash };
}
