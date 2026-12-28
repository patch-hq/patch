import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startedByChat, type ProcessTable } from '../src/chatProcess.js';

const table = (parents: Record<number, number>, chat: number[]): ProcessTable => ({
  parentOf: (pid) => parents[pid],
  carriesChat: (pids) => pids.some((p) => chat.includes(p)),
});

test('startedByChat: any process above, however far, with a chat token', () => {
  const parents = { 40: 30, 30: 20, 20: 1 };
  assert.equal(startedByChat(table(parents, [20]), 40), true);
  assert.equal(startedByChat(table(parents, []), 40), false);
  assert.equal(startedByChat(table(parents, [99]), 40), false);
});

test(
  'startedByChat: a command that drops the token is still seen under the agent',
  { skip: process.platform === 'win32' },
  () => {
    // node (the agent, with the token) starts node (its command, without it).
    const module = new URL('../src/chatProcess.ts', import.meta.url).href;
    const check = `import(${JSON.stringify(module)}).then((m) => console.log(m.startedByChat()))`;
    const agent = `
      const env = { ...process.env };
      delete env.PATCH_CHAT_BEARER;
      const args = ['--import', 'tsx', '-e', ${JSON.stringify(check)}];
      const run = require('node:child_process').spawnSync(process.execPath, args, { env, encoding: 'utf8' });
      process.stdout.write(run.stdout + run.stderr);
    `;
    const run = spawnSync(process.execPath, ['-e', agent], {
      env: { ...process.env, PATCH_CHAT_BEARER: 'chat.c1.mac' },
      encoding: 'utf8',
      cwd: new URL('..', import.meta.url).pathname,
    });
    assert.equal(run.stdout.trim(), 'true', run.stderr);
  },
);
