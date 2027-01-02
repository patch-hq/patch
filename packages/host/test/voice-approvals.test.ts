// A spoken yes answers an agent's own tool and nothing that needs a person in an app: trust for a folder, or any
// request whose wire definition is not a terminal's to allow.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import pino from 'pino';
import { cardOf, REQUESTS, type RequestId } from '@patch/wire/access';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.shutdown();
});

const NO_NAMES = { chat: () => undefined, computer: () => undefined, account: () => undefined };

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'patch-voice-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-voice-folder-')));
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
  });
  daemons.push(d);
  return { d, chatId: await d.spawner.spawn({ folder }) };
}

it('leaves the folder-trust card to a person in an app, and speaks the agent’s own tool', async () => {
  const { d, chatId } = await start();
  void d.permissions.raise(chatId, {
    requestId: 'trust-1',
    tool: 'Trust this folder',
    args: { folder: '/x' },
    access: cardOf([{ request: 'folder.trust', subject: {} }], NO_NAMES),
    transient: true,
  });
  void d.permissions.request(chatId, 'Bash', { command: 'ls' }, 'list');
  expect(d.permissions.requestsFor(chatId)).toHaveLength(2);
  expect(d.permissions.approvalsFor(chatId).map((ev) => ev.request.tool)).toEqual(['Bash']);
});

it('refuses an approval of the folder-trust card that does not come from an app', async () => {
  const { d, chatId } = await start();
  void d.permissions.raise(chatId, {
    requestId: 'trust-1',
    tool: 'Trust this folder',
    args: { folder: '/x' },
    access: cardOf([{ request: 'folder.trust', subject: {} }], NO_NAMES),
    transient: true,
  });
  expect(() => d.permissions.respond({ requestId: 'trust-1', decision: 'approve' })).toThrow(
    /only by the person in an app/,
  );
  expect(d.permissions.hasPending(chatId)).toBe(true);
});

it('speaks no request whose definition is not an agent’s own tool', () => {
  const needsApp = (Object.keys(REQUESTS) as RequestId[]).filter((id) => !REQUESTS[id].byTerminal);
  expect(needsApp).toContain('folder.trust');
});
