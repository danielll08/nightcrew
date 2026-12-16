import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const outputFile = join(tmpdir(), 'fake-cli-output.json');
writeFileSync(outputFile, JSON.stringify(process.argv, null, 2));
console.log('Delegation succeeded');
process.exit(0);
