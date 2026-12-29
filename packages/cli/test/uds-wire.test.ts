// What every CLI command sends over the host socket: method, path and body.
// The snapshot is the wire contract with the host; a change to it is a change to what the host receives.
// WIRE_SNAPSHOT=write rewrites it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const entry = join(here, '..', 'src', 'index.ts');
const snapshotPath = join(here, 'uds-wire.snapshot.json');

const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const CALLER = '01BX5ZZKBKACTAV9WEVGEMMVRY';

const CASES: string[][] = [
  ['chats', 'list'],
  ['chats', 'list', '--archived', 'only'],
  ['chats', 'list', '--archived', 'include'],
  ['chats', 'peek', ID, '--limit', '5'],
  ['chats', 'history', ID, '--from-seq', '3', '--limit', '4'],
  ['chats', 'get', ID],
  ['chats', 'peek', '01ARZ3'],
  [
    'chats',
    'spawn',
    '/tmp',
    '--prompt',
    'hi',
    '--name',
    'n',
    '--hidden',
    '--account',
    'acc',
    '--model',
    'm',
    '--dangerously-skip-permissions',
  ],
  ['chats', 'send-to', ID, 'hello', '--confirm-archived'],
  ['chats', 'stop', ID],
  ['chats', 'resume-now', ID],
  ['chats', 'continue', ID],
  ['chats', 'archive', ID, '--archived', 'false'],
  ['chats', 'set-model', ID, 'some-model'],
  ['chats', 'disable', ID, '--disabled', 'false'],
  ['list', '--active'],
  ['send', ID, 'hello'],
  ['history', ID, '--limit', '2'],
  ['stop', ID],
  ['__complete-folder'],
  ['__complete-folder', '/tmp/x y'],
  ['threads', 'list'],
  ['threads', 'send-to', 'manager', 'hello'],
  [
    'activity',
    '--since',
    '1000',
    '--until',
    '2000',
    '--messages-cursor',
    '5',
    '--sessions',
    '--sessions-cursor',
    '6',
    '--limit',
    '7',
  ],
  ['jobs', 'list'],
  ['jobs', 'get', 'j1'],
  ['jobs', 'create', '@JOBFILE'],
  ['jobs', 'create', '--script', './run.sh', '--cron', '0 3 * * *', '--utc'],
  ['jobs', 'update', 'j1', '@JOBFILE'],
  ['jobs', 'delete', 'j1', '--yes'],
  ['jobs', 'enable', 'j1'],
  ['jobs', 'disable', 'j1'],
  ['jobs', 'run', 'j1'],
  ['jobs', 'test-gate', 'j1'],
  ['jobs', 'runs', 'j1', '--limit', '7'],
  ['jobs', 'hooks', 'j1', '--limit', '8'],
  ['hooks', 'list'],
  ['hooks', 'tail', '--id', 'j1', '--limit', '9'],
  ['hooks', 'tail'],
  ['hosts', 'get'],
  ['hosts', 'folders', 'list'],
  ['hosts', 'folders', 'add', '/srv/x'],
  ['hosts', 'folders', 'remove', '/srv/x'],
  ['hosts', 'backends'],
  ['hosts', 'models'],
  ['hosts', 'install', 'comp'],
  ['hosts', 'uninstall', 'comp'],
  ['hosts', 'update'],
  ['host', 'status'],
  ['host', 'clean'],
  ['accounts', 'list'],
  ['accounts', 'order', 'claude', 'a1', 'a2'],
  ['accounts', 'strategy', 'claude', 'round-robin'],
  ['doctor'],
];

interface Seen {
  method: string;
  path: string;
  body?: unknown;
}

const ANSWER = {
  ok: true,
  queued: true,
  chatId: ID,
  hostId: 'h1',
  chats: [{ chatId: ID, name: 'x', status: 'idle' }],
  jobs: [
    {
      id: 'j1',
      trigger: { type: 'webhook' },
      gate: { hostId: 'h1', folder: '/f', command: './check.sh' },
    },
  ],
  runs: [],
  webhooks: [],
  events: [],
  recents: [],
  completions: [],
  removed: [],
  unreadable: [],
  roots: [],
  recent: [],
  backends: [],
  accounts: [],
  strategies: {},
  models: [],
};

async function record(args: string[], dir: string, socket: string): Promise<Seen[]> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      // `jobs create --script` names the job after the clock and files it under the working folder.
      const text = Buffer.concat(chunks)
        .toString('utf8')
        .replace(/job-\d{13}/g, 'job-NOW')
        .replaceAll(process.cwd(), '<cwd>');
      seen.push({
        method: req.method ?? '',
        path: req.url ?? '',
        ...(text.length > 0 ? { body: JSON.parse(text) } : {}),
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ANSWER));
    });
  });
  await new Promise<void>((r) => server.listen(socket, r));
  const jobFile = join(dir, 'job.json');
  writeFileSync(jobFile, JSON.stringify({ name: 'n' }));
  await new Promise<void>((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', entry, ...args.map((a) => (a === '@JOBFILE' ? jobFile : a))],
      {
        env: {
          PATH: process.env['PATH'] ?? '',
          PATCH_HOME: dir,
          PATCH_SERVER_URL: 'http://127.0.0.1:1',
          PATCH_HOST_SOCKET: socket,
          PATCH_CHAT_BEARER: `chat.${CALLER}.mac`,
        },
        stdio: 'ignore',
      },
    );
    child.on('exit', () => resolve());
  });
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  return seen;
}

test('every command sends the same requests over the host socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-wire-'));
  const actual: Record<string, Seen[]> = {};
  try {
    for (const [i, args] of CASES.entries()) {
      actual[args.join(' ')] = await record(args, dir, join(dir, `s${i}.sock`));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (process.env['WIRE_SNAPSHOT'] === 'write') {
    writeFileSync(snapshotPath, JSON.stringify(actual, null, 2) + '\n');
    return;
  }
  assert.deepEqual(actual, JSON.parse(readFileSync(snapshotPath, 'utf8')));
});
