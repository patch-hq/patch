// `patch-server key import --data <dir>`: keep the secrets keys a server move
// carried (spec/11 § Moving the server). The keys arrive as JSON on stdin,
// `{"<account folder>": "<base64 key>"}`. Each must decrypt that account's
// `secrets.json` in <dir> before anything is stored, and read back from the
// store; any failure exits non-zero and stores nothing for the rest.

import { readFileSync } from 'node:fs';
import { defaultKeysDir, importKeys, platformKeyStore } from '../secrets-key/index.js';

function fail(message: string): never {
  process.stderr.write(`patch-server key: ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const data = args[0] === 'import' && args[1] === '--data' ? args[2] : undefined;
if (!data) fail('usage: patch-server key import --data <data dir>   (keys as JSON on stdin)');
try {
  importKeys(
    data,
    defaultKeysDir(),
    JSON.parse(readFileSync(0, 'utf8')) as Record<string, string>,
    platformKeyStore,
  );
} catch (err) {
  fail((err as Error).message);
}
