import { strict as assert } from 'node:assert';
import { recoverOrphanedDelegations } from './orphan-recovery.ts';

// Minimal unit test for the recovery exported function.
async function testRecoverySmoke() {
    const state = {
        lastCycleAt: null,
        cycleSeq: 0,
        shiftStartedAt: new Date().toISOString(),
        delegationsUsed: 0,
        delegationHistory: []
    };
    
    try {
        const logs = await recoverOrphanedDelegations(state);
        assert(Array.isArray(logs), "logs should be an array");
        console.log("orphan recovery smoke test passed");
    } catch (e) {
        console.error("orphan recovery smoke test failed", e);
        process.exit(1);
    }
}

void testRecoverySmoke();
