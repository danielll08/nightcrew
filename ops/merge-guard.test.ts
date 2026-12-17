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

function setupTestEnv(cycleId: string, branchName: string) {
  const tmpBase = join(tmpdir(), `merge-test-${cycleId}-${Date.now()}`);
  const repoDir = join(tmpBase, "repo");
  const worktreeDir = join(tmpBase, "wt");
  initTestRepo(repoDir);
  mkdirSync(worktreeDir, { recursive: true });
  mkdirSync(join(worktreeDir, "node_modules"), { recursive: true });
  writeFileSync(join(worktreeDir, "package.json"), JSON.stringify({
    name: "test-pkg",
    scripts: { test: "node -e 'process.exit(0)'" }
  }));
  return { tmpBase, repoDir, worktreeDir };
}

function finishTest(tmpBase: string) {
  rmSync(tmpBase, { recursive: true, force: true });
}

describe("merge-guard tests", () => {
  it("merges small clean diff successfully, removes worktree and deletes branch", () => {
    const { tmpBase, repoDir, worktreeDir } = setupTestEnv("001", "night/cyc-20261217-001");

    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-001"], { cwd: repoDir });
    writeFileSync(join(repoDir, "file1.ts"), "export const x = 1;\n");
    spawnSync("git", ["add", "file1.ts"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "fix: small fix"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-001"], { cwd: repoDir });

    const result = attemptMerge("cyc-20261217-001", worktreeDir, "fix small bug", repoDir);
    strictEqual(result.merged, true);
    ok(result.hash);

    const branchRes = spawnSync("git", ["branch", "--list", "night/cyc-20261217-001"], { cwd: repoDir, encoding: "utf-8" });
    strictEqual(branchRes.stdout.trim(), "");

    finishTest(tmpBase);
  });

  it("skips merge when diff touches runs/", () => {
    const { tmpBase, repoDir, worktreeDir } = setupTestEnv("002", "night/cyc-20261217-002");

    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-002"], { cwd: repoDir });
    mkdirSync(join(repoDir, "runs"), { recursive: true });
    writeFileSync(join(repoDir, "runs", "bad.txt"), "forbidden\n");
    spawnSync("git", ["add", "runs/bad.txt"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "add runs file"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-002"], { cwd: repoDir });

    const result = attemptMerge("cyc-20261217-002", worktreeDir, "forbidden touch", repoDir);
    strictEqual(result.merged, false);
    ok(result.reason?.includes("restricted path touched"));

    finishTest(tmpBase);
  });

  it("skips merge when diff is oversized (>60 lines)", () => {
    const { tmpBase, repoDir, worktreeDir } = setupTestEnv("003", "night/cyc-20261217-003");

    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-003"], { cwd: repoDir });
    const largeContent = Array.from({ length: 70 }, (_, i) => `line ${i}\n`).join("");
    writeFileSync(join(repoDir, "large.ts"), largeContent);
    spawnSync("git", ["add", "large.ts"], { cwd: repoDir });
    spawnSync("git", ["commit", "-m", "add large file"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-003"], { cwd: repoDir });

    const result = attemptMerge("cyc-20261217-003", worktreeDir, "large diff", repoDir);
    strictEqual(result.merged, false);
    ok(result.reason?.includes("oversized diff"));

    finishTest(tmpBase);
  });

  it("skips merge on conflict and leaves working tree clean", () => {
    const { tmpBase, repoDir, worktreeDir } = setupTestEnv("004", "night/cyc-20261217-004");

    writeFileSync(join(repoDir, "README.md"), "main change\n");
    spawnSync("git", ["commit", "-am", "main update"], { cwd: repoDir });

    spawnSync("git", ["checkout", "HEAD~1"], { cwd: repoDir });
    spawnSync("git", ["checkout", "-b", "night/cyc-20261217-004"], { cwd: repoDir });
    writeFileSync(join(repoDir, "README.md"), "branch conflict change\n");
    spawnSync("git", ["commit", "-am", "branch update"], { cwd: repoDir });
    spawnSync("git", ["checkout", "main"], { cwd: repoDir });

    spawnSync("git", ["worktree", "add", worktreeDir, "night/cyc-20261217-004"], { cwd: repoDir });

    const result = attemptMerge("cyc-20261217-004", worktreeDir, "conflict task", repoDir);
    strictEqual(result.merged, false);
    strictEqual(result.reason, "merge conflict");

    const statusRes = spawnSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf-8" });
    strictEqual(statusRes.stdout.trim(), "");

    finishTest(tmpBase);
  });
});
