// `patch-server key import --data <dir>`: keep the secrets keys a server move
// carried (spec/11 § Moving the server). The keys arrive as JSON on stdin,
// `{"<account folder or server key name>": "<base64 key>"}`. Each must decrypt
// what it locks in <dir> (an account's `secrets.json`, `server-secrets.json`)
// before anything is stored, and read back from the store; any failure exits
// non-zero and stores nothing for the rest.
//
// `patch-server key store`: which key store this server uses, having checked
// that it works. Exits 3, saying why, on a machine that has none; the installer
// asks this before the server first starts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultServerHome } from '../config.js';
import {
  KeyStoreError,
  defaultKeysDir,
  importKeys,
  platformKeyStore,
  usableKeyStore,
} from '../secrets-key/index.js';

/** The exit code of `key store` for "this machine has no key store". */
const EXIT_NO_KEY_STORE = 3;

function fail(message: string, code = 1): never {
  process.stderr.write(`patch-server key: ${message}\n`);
  process.exit(code);
}

const args = process.argv.slice(2);
if (args[0] === 'store') {
  const dataDir = process.env['PATCH_DATA_DIR'] ?? join(defaultServerHome(), 'data');
  try {
    process.stdout.write(`${usableKeyStore({ dataDir, keysDir: defaultKeysDir() })}\n`);
  } catch (err) {
    fail((err as Error).message, err instanceof KeyStoreError ? EXIT_NO_KEY_STORE : 1);
  }
  process.exit(0);
}
const data = args[0] === 'import' && args[1] === '--data' ? args[2] : undefined;
if (!data) {
  fail(
    'usage: patch-server key import --data <data dir>   (keys as JSON on stdin)\n       patch-server key store',
  );
}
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
