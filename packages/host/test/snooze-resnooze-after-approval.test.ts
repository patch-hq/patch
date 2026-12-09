// spec/04 § Snooze: an until-complete snooze that a bare approval request
// ended goes back on once the person answers it.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SNOOZE_UNTIL_COMPLETE, type WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-resnz-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-resnz-f-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder };
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function requestId(events: WireEvent[]): string {
  const req = events.find((e) => e.type === 'chat.permission_request');
  expect(req).toBeDefined();
  return (req as unknown as { requestId: string }).requestId;
}

describe('re-snooze after an approval', () => {
  it('returns an until-complete chat to its snooze once the approval is answered', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({
      folder,
      permissionMode: 'default',
      prompt: '[[bash-permission]]',
    });
    await daemon.snooze.set(chatId, SNOOZE_UNTIL_COMPLETE);
    await tick();
    // The prompt ended the snooze.
    expect(daemon.chatState.get(chatId)?.snoozedUntil).toBeNull();

    const before = events.length;
    daemon.permissions.respond({ requestId: requestId(events), decision: 'approve' });
    await tick();
    // Snoozed again while the approved turn ran (the mock turn then finishes,
    // which ends an until-complete snooze the usual way).
    const states = events.slice(before).filter((e) => e.type === 'chat.state') as unknown as {
      snoozedUntil?: number | null;
    }[];
    expect(states.some((e) => e.snoozedUntil === SNOOZE_UNTIL_COMPLETE)).toBe(true);
  });

  it('does not re-snooze after the person unsnoozes it themselves', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({
      folder,
      permissionMode: 'default',
      prompt: '[[bash-permission]]',
    });
    await daemon.snooze.set(chatId, SNOOZE_UNTIL_COMPLETE);
    await tick();
    await daemon.snooze.set(chatId, null);
    daemon.permissions.respond({ requestId: requestId(events), decision: 'approve' });
    await tick();
    expect(daemon.chatState.get(chatId)?.snoozedUntil).toBeNull();
  });
});
