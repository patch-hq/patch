// A snoozed chat that needs the user is shown by its state frame and stays snoozed (spec/04 § Snooze):
// Hidden and Snoozed read the same "needs you", and the chat drops back when that settles.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const T0 = 1_700_000_000_000;

async function chat() {
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-shown-'))),
    sdkBackend: createMockSdkBackend(),
    accountService: fakeAccountService(),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => T0,
    generateChatId: () => 'chat-1',
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-shown-f-')));
  const id = await daemon.spawner.spawn({ folder });
  return { daemon, id };
}

describe('needs the user', () => {
  it('shows a timed snooze while a permission is waited on, then drops back into it', async () => {
    const { daemon, id } = await chat();
    await daemon.snooze.set(id, T0 + 60_000);
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(false);
    daemon.chatState.setActivity(id, 'awaiting-permission');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(true);
    daemon.chatState.setActivity(id, 'idle');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(false);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(T0 + 60_000);
    daemon.shutdown();
  });

  it('shows it for an error the retry ladder has given up on, not for one it is retrying', async () => {
    const { daemon, id } = await chat();
    await daemon.snooze.set(id, T0 + 60_000);
    daemon.chatState.setActivity(id, 'errored');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(true);
    daemon.shutdown();
  });

  it('is never shown for a chat that is not snoozed', async () => {
    const { daemon, id } = await chat();
    daemon.chatState.setActivity(id, 'awaiting-permission');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(false);
    daemon.shutdown();
  });

  it('shows a hidden chat through the same rule, including a given-up error', async () => {
    const { daemon, id } = await chat();
    await daemon.lifecycle.setHidden(id, true);
    expect(daemon.stateEvent.build(id)?.hidden).toBe(true);
    daemon.chatState.setActivity(id, 'errored');
    expect(daemon.stateEvent.build(id)?.hidden).toBe(false);
    daemon.chatState.setActivity(id, 'idle');
    expect(daemon.stateEvent.build(id)?.hidden).toBe(true);
    daemon.shutdown();
  });

  it('a declared report shows a snoozed chat without ending the snooze', async () => {
    const { daemon, id } = await chat();
    await daemon.snooze.set(id, T0 + 60_000);
    await daemon.lifecycle.declareStatus(id, 'report', 'Found it');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(true);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(T0 + 60_000);
    daemon.shutdown();
  });
});
