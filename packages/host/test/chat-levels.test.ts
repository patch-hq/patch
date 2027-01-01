// "Let this chat use Bash" lasts as it says: for that tool and that chat, through a restart, until it is undone,
// and never for a turn outside content started (spec/10 § Asking a person).

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import type { ChatPermissionRequestEvent, WireEvent } from '@patch/wire';
import { SCREEN_CONTROL_TOOL } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.shutdown();
});

function host(home: string, events: WireEvent[]) {
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => void events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    permissionModeDefault: 'default',
  });
  daemons.push(d);
  return d;
}

const ask = (d: Daemon, chatId: string, tool = 'Bash') =>
  d.permissions.request(chatId, tool, { command: 'ls' }, 'List');
const card = (d: Daemon, chatId: string): ChatPermissionRequestEvent =>
  d.permissions.requestsFor(chatId)[0]!;

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'patch-levels-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-levels-folder-')));
  const events: WireEvent[] = [];
  const d = host(home, events);
  const chatId = await d.spawner.spawn({ folder });
  return { home, events, d, chatId };
}

/** The person allows the open card at the chat level. */
const allowChat = (d: Daemon, chatId: string): void =>
  d.permissions.respond({
    requestId: card(d, chatId).requestId,
    decision: 'approve',
    level: 'chat',
    fromApp: true,
  });

describe('a request allowed for the chat', () => {
  it('offers the levels its group can be allowed at, and the words of the request', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    expect(card(d, chatId).request.access).toMatchObject({
      request: 'command.run',
      group: 'files',
    });
    expect(card(d, chatId).request.levels?.map((l) => l.level)).toEqual(['chat']);
  });

  it('is not asked again for that tool, and is for any other', async () => {
    const { d, chatId } = await start();
    const first = ask(d, chatId);
    allowChat(d, chatId);
    expect(await first).toMatchObject({ approve: true });
    expect(await ask(d, chatId)).toMatchObject({ approve: true, by: 'user' });
    expect(d.permissions.hasPending(chatId)).toBe(false);
    void ask(d, chatId, 'Write');
    expect(d.permissions.hasPending(chatId)).toBe(true);
  });

  it('is echoed with the level that was chosen', async () => {
    const { d, chatId, events } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'chat.permission_response', level: 'chat', approve: true }),
    );
  });

  it('lasts through a restart, and not for another chat', async () => {
    const { home, d, chatId } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    const again = host(home, []);
    again.startup.hydrate();
    expect(await ask(again, chatId)).toMatchObject({ approve: true });
    expect(again.permissions.levels.has('another-chat', 'Bash')).toBe(false);
  });

  it('ends when the person undoes it by the request that granted it, through a restart too', async () => {
    const { home, d, chatId } = await start();
    void ask(d, chatId);
    const { requestId } = card(d, chatId);
    allowChat(d, chatId);
    d.permissions.levels.undo(chatId, 'another-request');
    expect(d.permissions.levels.has(chatId, 'Bash')).toBe(true);
    d.permissions.levels.undo(chatId, requestId);
    const again = host(home, []);
    again.startup.hydrate();
    void ask(again, chatId);
    expect(again.permissions.hasPending(chatId)).toBe(true);
  });

  it('is not used by a turn that outside content started', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    d.permissionMode.forRestrictedCaller(chatId, async () => {
      void ask(d, chatId);
    });
    expect(d.permissions.hasPending(chatId)).toBe(true);
  });
});

describe('a screen card allowed for all agents', () => {
  it('is the computer’s own mode: the answer carries the session allow the screen gate turns into it', async () => {
    const { d, chatId } = await start();
    const asked = d.permissions.request(chatId, SCREEN_CONTROL_TOOL, {}, 'Use the screen');
    expect(card(d, chatId).request.access).toMatchObject({
      request: 'screen.use',
      group: 'screen',
    });
    expect(card(d, chatId).request.levels?.map((l) => l.level)).toEqual(['chat', 'all-agents']);
    d.permissions.respond({
      requestId: card(d, chatId).requestId,
      decision: 'approve',
      level: 'all-agents',
      fromApp: true,
    });
    expect(await asked).toMatchObject({ approve: true, sessionAllow: true });
  });

  it('is not the computer’s mode when only this chat was allowed', async () => {
    const { d, chatId } = await start();
    const asked = d.permissions.request(chatId, SCREEN_CONTROL_TOOL, {}, 'Use the screen');
    d.permissions.respond({
      requestId: card(d, chatId).requestId,
      decision: 'approve',
      level: 'chat',
      fromApp: true,
    });
    expect(await asked).not.toHaveProperty('sessionAllow');
  });
});
