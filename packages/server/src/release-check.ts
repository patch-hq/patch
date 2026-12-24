// Can this build run on this machine and this data? The installer asks the new release before it
// switches to it (`patch-server check`), while the old server may be serving the same folder, so
// everything here only reads. Whether the server should start now (a move in progress) is not asked.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { ACCOUNTS_DIR } from './account-data.js';
import { defaultServerHome, readEnvConfig } from './config.js';
import { schemaProblem, userVersion } from './db/migrate.js';
import { loadModules } from './db/registry.js';
import { SCHEMA } from './db/schema.js';
import { openUntouched } from './db/sqlite.js';
import { openSealedStore } from './sealed-store.js';
import { checkLockedFiles, platformKeyStore } from './secrets-key/index.js';
import { DATABASE_FILE, STORE_MODULES } from './store.js';

/** Reading a version is a look at the file's header, so it costs the same whatever the database holds. */
function databaseProblems(dataDir: string): string[] {
  const accounts = join(dataDir, ACCOUNTS_DIR);
  const folders = existsSync(accounts) ? readdirSync(accounts) : [];
  const problems: string[] = [];
  for (const folder of folders) {
    const path = join(accounts, folder, DATABASE_FILE);
    if (!existsSync(path)) continue;
    const db = openUntouched(path);
    try {
      const problem = schemaProblem(userVersion(db), SCHEMA);
      if (problem) problems.push(`${ACCOUNTS_DIR}/${folder}/${DATABASE_FILE}: ${problem}`);
    } finally {
      db.close();
    }
  }
  return problems;
}

/**
 * Throws unless every locked file in the data folder opens with a key this computer can give now:
 * a missing or locked key store would otherwise show only when the new server starts, after the switch.
 */
function unsealSecrets(dataDir: string, env: NodeJS.ProcessEnv): void {
  const storeFor = (accountDir: string) =>
    platformKeyStore({
      accountDir,
      dataDir,
      keysDir: join(defaultServerHome(env), 'keys'),
      keyDir: env['PATCH_KEY_DIR'],
    });
  // Opening it reads it.
  openSealedStore(dataDir, (name) => storeFor(join(dataDir, name)));
  const accounts = join(dataDir, ACCOUNTS_DIR);
  for (const folder of existsSync(accounts) ? readdirSync(accounts) : []) {
    const accountDir = join(accounts, folder);
    checkLockedFiles(storeFor(accountDir), accountDir);
  }
}

/** What the launcher fixes for the boot and for `check`; server.env cannot change these. */
const LAUNCHER_KEYS = [
  'PATCH_SERVER_HOME',
  'PATCH_DATA_DIR',
  'PATCH_DOWNLOADS_DIR',
  'PATCH_WEB_DIST',
  'NODE_ENV',
  'PATCH_VERSION',
  'PATCH_GIT_SHA',
  'PATCH_BUILT_AT',
  'PATCH_SERVER_SHA',
];

/**
 * What the unit gives the server: server.env read as data (systemd takes it as a list of
 * assignments, so it is never run as shell), under the values the launcher has fixed.
 *
 * `parseEnv` is looser than systemd and never refuses a line: it ends a value at a `#`, drops
 * backticks, and accepts `export` and spaces around `=`. None of that makes a valid setting look
 * invalid, so the check never refuses what the unit accepts. It can accept what the boot refuses:
 * `PORT=3970 # note` reads as 3970 here, while systemd passes the whole text and the boot rejects it.
 */
export function serverEnv(home: string, launcher: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const fixed = LAUNCHER_KEYS.map((key) => [key, launcher[key]] as const);
  return {
    ...parseEnv(readFileSync(join(home, 'server.env'), 'utf8')),
    ...Object.fromEntries(fixed.filter(([, value]) => value !== undefined)),
  };
}

/** The first thing that stops this build running here, or null. */
export async function releaseProblem(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  try {
    const { dataDir } = readEnvConfig(env);
    if (dataDir === null) return 'PATCH_DATA_DIR is not set';
    // Every module the server runs, and the native code it loads, under this machine's Node.
    await import('./start.js');
    await loadModules(STORE_MODULES);
    unsealSecrets(dataDir, env);
    return databaseProblems(dataDir)[0] ?? null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
