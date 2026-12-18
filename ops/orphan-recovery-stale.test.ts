import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { safeSpawnSync } from './spawn-helper.ts';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverOrphanedDelegations } from './orphan-recovery.ts';

test('recoverOrphanedDelegations cleans up stale worktrees', async () => {
    // 1. Setup a temp repo fixture
    const tmpRepo = mkdtempSync(join(tmpdir(), 'nightcrew-test-repo-'));
    safeSpawnSync('git', ['init'], { cwd: tmpRepo });
    safeSpawnSync('git', ['config', 'user.email', 'test@test.com'], { cwd: tmpRepo });
    safeSpawnSync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo });
    
    // Recovery compares against `main`, so pin the fixture's default branch name.
    safeSpawnSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: tmpRepo });

    // Minimal package.json on MAIN (committed before the orphan branch is created, so both
    // main and the branch carry it). Without it recovery's `npm install` fails in the fixture
    // and the branch is always discarded, so the success path would never run.
    writeFileSync(join(tmpRepo, 'package.json'), `${JSON.stringify({
        name: 'nightcrew-fixture',
        version: '1.0.0',
        private: true,
        scripts: { test: 'node -e "process.exit(0)"' }
    }, null, 2)}\n`);
    // Keep `npm install` off the network: the fixture needs no dependencies at all.
    writeFileSync(join(tmpRepo, '.npmrc'), 'audit=false\nfund=false\noffline=true\n');
    // attemptMerge requires node_modules in the recovery worktree; track it so the fixture does
    // not depend on npm materialising node_modules for a dependency-less package.
    mkdirSync(join(tmpRepo, 'node_modules'), { recursive: true });
    writeFileSync(join(tmpRepo, 'node_modules', '.keep'), '');

    // Create main branch
    writeFileSync(join(tmpRepo, 'initial.txt'), 'content');
    safeSpawnSync('git', ['add', '.'], { cwd: tmpRepo });
    safeSpawnSync('git', ['commit', '-m', 'Initial'], { cwd: tmpRepo });
    
    // 2. Create orphaned delegation branch
    safeSpawnSync('git', ['checkout', '-b', 'night/cyc-fixture'], { cwd: tmpRepo });
    writeFileSync(join(tmpRepo, 'file.txt'), 'branch-content');
    safeSpawnSync('git', ['add', '.'], { cwd:  tmpRepo });
    safeSpawnSync('git', ['commit', '-m', 'Fixture commit'], { cwd: tmpRepo });
    
    // Back on main first: git refuses a worktree add for a branch already checked out
    // in the main worktree, which would make the stale-worktree setup impossible.
    safeSpawnSync('git', ['checkout', 'main'], { cwd: tmpRepo });

    // Create a stale worktree for this branch
    const staleWt = join(tmpRepo, 'stale-wt');
    safeSpawnSync('git', ['worktree', 'add', staleWt, 'night/cyc-fixture'], { cwd: tmpRepo });
    const before = safeSpawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: tmpRepo, encoding: 'utf-8' }).stdout;
    assert(before.includes('stale-wt'), `Stale worktree should exist before recovery: ${before}`);
    
    // 3. Mock the current process directory and run recovery
    // Note: recoverOrphanedDelegations uses process.cwd() as REPO_ROOT
    const originalCwd = process.cwd();
    const priorTestContext = process.env.NODE_TEST_CONTEXT;
    process.chdir(tmpRepo);
    // NODE_TEST_CONTEXT is cleared only for the nested call (the recursion guard stays in the
    // product); restore it in the finally block.
    delete process.env.NODE_TEST_CONTEXT;
    
    try {
        const logs = await recoverOrphanedDelegations();
        
        // Assert logs indicate the merge path ran (real log string: "- recovery: successfully merged <branch>")
        assert(
            logs.some(l => l.includes('successfully merged night/cyc-fixture')),
            `Logs did not indicate recovery: ${logs.join(', ')}`
        );
        
        // Assert stale worktree is gone from git list
        const list = safeSpawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: tmpRepo, encoding: 'utf-8' }).stdout;
        assert(!list.includes('stale-wt'), 'Stale worktree should be removed');
        assert(!existsSync(staleWt), 'Stale worktree directory should be removed from disk');
        
    } finally {
        process.chdir(originalCwd);
        if (priorTestContext === undefined) {
            delete process.env.NODE_TEST_CONTEXT;
        } else {
            process.env.NODE_TEST_CONTEXT = priorTestContext;
        }
        rmSync(tmpRepo, { recursive: true, force: true });
    }
});
