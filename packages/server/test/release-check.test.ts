// `patch-server check` (src/release-check.ts): whether a release can run on this machine and its
// data, asked while the old server may still be using the same folder. It must change nothing.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEMA } from '../src/db/schema.js';
import { releaseProblem, serverEnv } from '../src/release-check.js';
import { openSealedStore } from '../src/sealed-store.js';
import { encrypt, obtainKey, platformKeyStore } from '../src/secrets-key/index.js';
import { decideBoot, MARKER_FILE } from '../src/server-move/marker.js';

const NEWEST = SCHEMA.migrations.at(-1)!.version;

/** A database at `version` whose newest commit is still in the log: held open, killed, or closed cleanly. */
const WRITER = `
const { DatabaseSync } = require('node:sqlite');
const [state, path, version] = process.argv.slice(1);
const db = new DatabaseSync(path);
db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(a)');
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.exec('PRAGMA user_version=' + version);
if (state === 'closed') db.close();
else if (state === 'sealed') { db.exec('PRAGMA journal_mode=DELETE'); db.close(); }
else if (state === 'killed') process.kill(process.pid, 'SIGKILL');
else { console.log('up'); setInterval(() => {}, 1000); }
`;

let dataDir: string;
let holder: ChildProcess | null = null;
const env = (extra: NodeJS.ProcessEnv = {}) => ({ PATCH_DATA_DIR: dataDir, ...extra });

/** Everything under the folder, with sizes and times, to see whether anything was touched. */
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const path = join(e.parentPath, e.name);
      const s = statSync(path);
      return `${path} ${s.size} ${s.mtimeMs}`;
    })
    .sort();
}

async function database(
  state: 'running' | 'killed' | 'closed' | 'sealed',
  version: number,
): Promise<void> {
  const folder = join(dataDir, 'accounts', 'a1');
  mkdirSync(folder, { recursive: true });
  const args = ['-e', WRITER, state, join(folder, 'patch.db'), String(version)];
  if (state === 'running') {
    holder = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve) => holder!.stdout!.once('data', resolve));
  } else {
    spawnSync(process.execPath, args);
  }
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'patch-check-'));
});
afterEach(() => {
  holder?.kill();
  holder = null;
  rmSync(dataDir, { recursive: true, force: true });
});

describe('the data', () => {
  it('a first install, with no data yet, can run', async () => {
    expect(await releaseProblem(env())).toBeNull();
  });

  it.each(['running', 'killed', 'closed', 'sealed'] as const)(
    'reads the version from a database whose server was %s, and touches no file',
    async (state) => {
      await database(state, NEWEST + 1);
      const before = snapshot(dataDir);
      expect(await releaseProblem(env())).toMatch(`schema ${NEWEST + 1}, this build only knows`);
      expect(snapshot(dataDir)).toEqual(before);
    },
  );

  it.each(['running', 'killed', 'closed', 'sealed'] as const)(
    'a database this build can upgrade is fine, whether its server was %s',
    async (state) => {
      await database(state, SCHEMA.oldestVersion);
      const before = snapshot(dataDir);
      expect(await releaseProblem(env())).toBeNull();
      expect(snapshot(dataDir)).toEqual(before);
    },
  );

  it('a log that only its index can be read through is not read by making one', async () => {
    await database('killed', NEWEST);
    rmSync(join(dataDir, 'accounts', 'a1', 'patch.db-shm'));
    const before = snapshot(dataDir);
    expect(await releaseProblem(env())).toMatch('cannot be read without being changed');
    expect(snapshot(dataDir)).toEqual(before);
  });

  it('a database older than this build can upgrade from is refused', async () => {
    await database('closed', SCHEMA.oldestVersion - 1);
    expect(await releaseProblem(env())).toMatch('can only upgrade from');
  });

  it('makes nothing: no token, no key, no account', async () => {
    await releaseProblem(env());
    expect(readdirSync(dataDir)).toEqual([]);
  });
});

describe('the sealed secrets', () => {
  let keys: string;
  beforeEach(() => void (keys = mkdtempSync(join(tmpdir(), 'patch-check-keys-'))));
  afterEach(() => rmSync(keys, { recursive: true, force: true }));

  const storeFor = (name: string) =>
    platformKeyStore({
      accountDir: join(dataDir, name),
      dataDir,
      keysDir: keys,
      keyDir: keys,
    });
  const check = () => releaseProblem(env({ PATCH_KEY_DIR: keys }));
  const forgetKeys = () => {
    for (const name of readdirSync(keys)) rmSync(join(keys, name), { recursive: true });
  };

  it('can be opened: nothing is written', async () => {
    openSealedStore(dataDir, storeFor).set('relay-key', 'k');
    const before = snapshot(dataDir);
    expect(await check()).toBeNull();
    expect(snapshot(dataDir)).toEqual(before);
  });

  it('whose key is gone stops the install', async () => {
    openSealedStore(dataDir, storeFor).set('relay-key', 'k');
    forgetKeys();
    expect(await check()).toMatch(/key store does not hold/);
  });

  it('of an account whose key is gone stop the install', async () => {
    const account = join(dataDir, 'accounts', 'a1');
    mkdirSync(account, { recursive: true });
    writeFileSync(
      join(account, 'secrets.json'),
      encrypt(obtainKey(storeFor('accounts/a1'), account), '{}'),
    );
    expect(await check()).toBeNull();
    forgetKeys();
    expect(await check()).toMatch(/key store does not hold its key/);
  });
});

describe('a server in a move still installs', () => {
  it.each([
    [
      'a source that has handed over',
      {
        role: 'source',
        state: 'handed-over',
        moveId: 'm',
        hosts: [],
        targetHostId: 'h',
        targetName: 't',
        at: 1,
      },
      'handed-over',
    ],
    [
      'a copy that has no receipt yet',
      {
        role: 'incoming',
        moveId: 'm',
        hosts: [],
        state: 'frozen',
        targetHostId: 'h',
        targetName: 't',
        rootHash: 'a'.repeat(64),
        at: 1,
      },
      'refused',
    ],
  ])('%s', async (_name, marker, boot) => {
    writeFileSync(join(dataDir, MARKER_FILE), JSON.stringify(marker));
    const before = snapshot(dataDir);
    expect(await releaseProblem(env())).toBeNull();
    expect(snapshot(dataDir)).toEqual(before);
    expect(decideBoot(dataDir).kind).toBe(boot);
  });
});

describe('the config', () => {
  it('says what is wrong with it', async () => {
    expect(await releaseProblem(env({ PATCH_SOCKET: 'relative.sock' }))).toMatch('absolute path');
  });

  it('does not repeat a relay address, which can carry a secret', async () => {
    const problem = await releaseProblem(
      env({ PATCH_RELAY_URL: 'https://user:hunter2@relay.example' }),
    );
    expect(problem).toMatch('ws:// or wss://');
    expect(problem).not.toMatch('hunter2');
  });

  it('names a setting that is wrong, never its value', async () => {
    expect(await releaseProblem(env({ PORT: 'hunter2' }))).not.toMatch('hunter2');
    expect(
      await releaseProblem(env({ PATCH_WEBHOOK_REQUEST_RETENTION_DAYS: 'hunter2' })),
    ).not.toMatch('hunter2');
  });

  it('needs a data folder that exists', async () => {
    expect(await releaseProblem({ PATCH_DATA_DIR: join(dataDir, 'missing') })).toMatch(
      'does not exist',
    );
    expect(await releaseProblem({})).toMatch('PATCH_DATA_DIR is not set');
  });
});

describe('server.env, read as the unit reads it: as data', () => {
  const template = readFileSync(
    join(import.meta.dirname, '..', 'release', 'server.env.example'),
    'utf8',
  );
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'patch-check-home-'));
    mkdirSync(join(home, 'data'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  /** What the launcher exports before it runs `check`. */
  const launcherEnv = (): NodeJS.ProcessEnv => ({
    PATCH_SERVER_HOME: home,
    PATCH_DATA_DIR: join(home, 'data'),
    PATCH_DOWNLOADS_DIR: join(home, 'downloads'),
    PATCH_WEB_DIST: join(home, 'release', 'web'),
    NODE_ENV: 'production',
    PATCH_VERSION: '1.2.3',
  });
  const problemWith = (text: string) => {
    writeFileSync(join(home, 'server.env'), text);
    return releaseProblem(serverEnv(home, launcherEnv()));
  };

  it('accepts the template the installer writes', async () => {
    expect(await problemWith(template)).toBeNull();
  });

  // Each of these is a valid value for systemd's EnvironmentFile that a shell would split, run or expand.
  it.each([
    ['spaces', 'PATCH_SOCKET=/run/patch server/x.sock'],
    ['& ; $ and a #', 'PATCH_RELAY_URL=wss://relay.example/x?a=b&c=$d;e#frag'],
    ['double quotes', 'PATCH_RELAY_URL="wss://relay.example/a b"'],
    ['single quotes', "PATCH_SOCKET='/run/it s/x.sock'"],
    ['an apostrophe inside', `PATCH_RELAY_URL="wss://relay.example/it's"`],
    ['backticks', 'PATCH_RELAY_URL=wss://relay.example/`x`'],
    ['carriage returns', 'PORT=3970\r\nHOST=127.0.0.1\r\n'],
    ['a line that is not an assignment at all', 'NAME=abc SECRETMARKER\nsomething else'],
  ])('accepts %s in a value', async (_what, line) => {
    expect(await problemWith(`${template}\n${line}\n`)).toBeNull();
  });

  it('fixes the layout whatever the file says, and runs nothing in it', async () => {
    const marker = join(home, 'PWNED');
    writeFileSync(
      join(home, 'server.env'),
      `PATCH_DATA_DIR=/elsewhere\nPATCH_VERSION=0\nX=$(touch ${marker})\n\`touch ${marker}\`\n`,
    );
    const env = serverEnv(home, launcherEnv());
    expect(env['PATCH_DATA_DIR']).toBe(join(home, 'data'));
    expect(env['PATCH_VERSION']).toBe('1.2.3');
    expect(existsSync(marker)).toBe(false);
  });

  it('is run by the real script, which names a wrong setting and runs nothing', () => {
    const marker = join(home, 'PWNED');
    writeFileSync(
      join(home, 'server.env'),
      `PORT=hunter2\nBROKEN=abc SECRETMARKER $(touch ${marker})\n`,
    );
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, '..', 'src', 'scripts', 'check.ts')],
      {
        cwd: join(import.meta.dirname, '..'),
        encoding: 'utf8',
        env: { ...process.env, ...launcherEnv() },
      },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toBe('patch-server check: Invalid PORT: not a whole number above zero\n');
    expect(`${run.stdout}${run.stderr}`).not.toMatch(/hunter2|SECRETMARKER/);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('loading the server to see that it loads', () => {
  /** The listeners, connections and timers a fresh process has after `script`, which must then end by itself. */
  function openAfter(script: string): string[] {
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `${script}; console.log(JSON.stringify(process.getActiveResourcesInfo()));`,
      ],
      {
        cwd: join(import.meta.dirname, '..'),
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    expect(run.status, run.stderr).toBe(0);
    return (JSON.parse(run.stdout.trim().split('\n').at(-1)!) as string[]).filter((name) =>
      ['TCPServerWrap', 'PipeServerWrap', 'TCPSocketWrap', 'Timeout'].includes(name),
    );
  }

  it('opens no listener, connection or timer', () => {
    expect(openAfter("await import('./src/start.ts')")).toEqual([]);
  });

  it('would see one', () => {
    const listen = "const net = await import('node:net'); const s = net.createServer()";
    expect(
      openAfter(
        `${listen}; await new Promise((r) => s.listen(0, '127.0.0.1', r)); setTimeout(() => s.close(), 200)`,
      ),
    ).toEqual(expect.arrayContaining(['TCPServerWrap', 'Timeout']));
  });
});
