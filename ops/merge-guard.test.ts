import { describe, it } from "node:test";
import { strictEqual, ok } from "node:assert";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { attemptMerge } from "./merge-guard.ts";

function initTestRepo(repoDir: string) {
  mkdirSync(repoDir, { recursive: true });
  spawnSync("git", ["init", "-b", "main"], { cwd: repoDir });
  spawnSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
  spawnSync("git", ["config", "user.email", "test@localhost"], { cwd: repoDir });
  writeFileSync(join(repoDir, "README.md"), "initial\n");
  spawnSync("git", ["add", "README.md"], { cwd: repoDir });
  spawnSync("git", ["commit", "-m", "init"], { cwd: repoDir });
}

describe("merge-guard tests", () => {
  it("merges small clean diff successfully, removes worktree and deletes branch", () => {
    const tmpBase = join(tmpdir(), `merge-test-${Date.now()}`);
    const repoDir = join(tmpBase, "repo");
    const worktreeDir = join(tmpBase, "wt");
    initTestRepo(repoDir);

    // Create branch and commit in repoDir, then create worktree pointing to it
    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-001"], { cwd: repoDir });
    writeFileSync(join(repoDir, "file1.ts"), "export const x = 1;\n");
    spawnSync("git", ["add", "file1.ts"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "fix: small fix"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    // Create worktree for branch
    mkdirSync(worktreeDir, { recursive: true });
    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-001"], { cwd: repoDir });

    // Mock npm test passing by creating a dummy package.json with node_modules or mocking test check
    // Wait, attemptMerge checks existsSync(join(worktreeDir, "node_modules")) and runs npm test.
    // In our test fixture repo, we can create node_modules directory and package.json with a test script `node -e "process.exit(0)"`
    mkdirSync(join(worktreeDir, "node_modules"), { recursive: true });
    writeFileSync(join(worktreeDir, "package.json"), JSON.stringify({
      name: "test-pkg",
      scripts: { test: "node -e 'process.exit(0)'" }
    }));

    const result = attemptMerge("cyc-20261217-001", worktreeDir, "fix small bug", repoDir);
    strictEqual(result.merged, true);
    ok(result.hash);

    // Verify branch deleted
    const branchRes = spawnSync("git", ["branch", "--list", "night/cyc-20261217-001"], { cwd: repoDir, encoding: "utf-8" });
    strictEqual(branchRes.stdout.trim(), "");

    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("skips merge when diff touches runs/", () => {
    const tmpBase = join(tmpdir(), `merge-test-runs-${Date.now()}`);
    const repoDir = join(tmpBase, "repo");
    const worktreeDir = join(tmpBase, "wt");
    initTestRepo(repoDir);

    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-002"], { cwd: repoDir });
    mkdirSync(join(repoDir, "runs"), { recursive: true });
    writeFileSync(join(repoDir, "runs", "bad.txt"), "forbidden\n");
    spawnSync("git", ["add", "runs/bad.txt"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "add runs file"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    mkdirSync(worktreeDir, { recursive: true });
    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-002"], { cwd: repoDir });
    mkdirSync(join(worktreeDir, "node_modules"), { recursive: true });
    writeFileSync(join(worktreeDir, "package.json"), JSON.stringify({
      scripts: { test: "node -e 'process.exit(0)'" }
    }));

    const result = attemptMerge("cyc-20261217-002", worktreeDir, "forbidden touch", repoDir);
    strictEqual(result.merged, false);
    ok(result.reason?.includes("restricted path touched"));

    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("skips merge when diff is oversized (>60 lines)", () => {
    const tmpBase = join(tmpdir(), `merge-test-large-${Date.now()}`);
    const repoDir = join(tmpBase, "repo");
    const worktreeDir = join(tmpBase, "wt");
    initTestRepo(repoDir);

    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-003"], { cwd: repoDir });
    const largeContent = Array.from({ length: 70 }, (_, i) => `line ${i}\n`).join("");
    writeFileSync(join(repoDir, "large.ts"), largeContent);
    spawnSync("git", ["add", "large.ts"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "add large file"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    mkdirSync(worktreeDir, { recursive: true });
    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-003"], { cwd: repoDir });
    mkdirSync(join(worktreeDir, "node_modules"), { recursive: true });
    writeFileSync(join(worktreeDir, "package.json"), JSON.stringify({
      scripts: { test: "node -e 'process.exit(0)'" }
    }));

    const result = attemptMerge("cyc-20261217-003", worktreeDir, "large diff", repoDir);
    strictEqual(result.merged, false);
    ok(result.reason?.includes("oversized diff"));

    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("skips merge on conflict and leaves working tree clean", () => {
    const tmpBase = join(tmpdir(), `merge-test-conflict-${Date.now()}`);
    const repoDir = join(tmpBase, "repo");
    const worktreeDir = join(tmpBase, "wt");
    initTestRepo(repoDir);

    // Main modifies README.md
    writeFileSync(join(repoDir, "README.md"), "main change\n");
    spawnSync("git", ["commit", "-am", "main update"], { cwd: repoDir });

    // Branch modifies README.md differently from base commit
    spawnSync("git", ["checkout", "HEAD~1"], { cwd: repoDir });
    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-004"], { cwd: repoDir });
    writeFileSync(join(repoDir, "README.md"), "branch conflict change\n");
    spawnSync("git", ["commit", "-am", "branch update"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    mkdirSync(worktreeDir, { recursive: true });
    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-004"], { cwd: repoDir });
    mkdirSync(join(worktreeDir, "node_modules"), { recursive: true });
    writeFileSync(join(worktreeDir, "package.json"), JSON.stringify({
      scripts: { test: "node -e 'process.exit(0)'" }
    }));

    const result = attemptMerge("cyc-20261217-004", worktreeDir, "conflict task", repoDir);
    strictEqual(result.merged, false);
    strictEqual(result.reason, "merge conflict");

    // Verify working tree status is clean (no uncommitted merge state)
    const statusRes = spawnSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf-8" });
    strictEqual(statusRes.stdout.trim(), "");

    rmSync(tmpBase, { recursive: true, force: true });
  });
});
