import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { recoverOrphanedDelegations } from './orphan-recovery.ts';

test('recoverOrphanedDelegations returns empty array in test context', async () => {
    process.env.NODE_TEST_CONTEXT = '1';
    try {
        const logs = await recoverOrphanedDelegations();
        assert(Array.isArray(logs), "logs should be an array");
        assert.equal(logs.length, 0, "logs should be empty in test context");
    } finally {
        delete process.env.NODE_TEST_CONTEXT;
    }
});
