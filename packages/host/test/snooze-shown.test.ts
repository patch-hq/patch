// A snoozed chat that gets stuck on a person leaves its snooze and says why; one that only reports is shown by its
// state frame and stays snoozed (spec/04 § Snooze). Hidden reads the same "needs you", and drops back when it settles.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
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

  it('a turn that failed ends the snooze, and says why in the chat', async () => {
    const { daemon, id } = await chat();
    await daemon.snooze.set(id, T0 + 60_000);
    daemon.chatState.setActivity(id, 'errored');
    daemon.emitState(id);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBeNull();
    expect(JSON.stringify(daemon.chatLog.read(id))).toContain(
      'Snooze ended: its last turn failed.',
    );
    daemon.shutdown();
  });

  it('is never shown for a chat that is not snoozed', async () => {
    const { daemon, id } = await chat();
    daemon.chatState.setActivity(id, 'awaiting-permission');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(false);
    daemon.shutdown();
  });

  it('shows a hidden chat through the same rule, including a failed turn', async () => {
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
    await daemon.lifecycle.declareReport(id, 'Found it');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(true);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(T0 + 60_000);
    daemon.shutdown();
  });

  it('a report stands only until the chat is opened, then the snoozed chat drops back', async () => {
    const { daemon, id } = await chat();
    await daemon.snooze.set(id, T0 + 60_000);
    await daemon.lifecycle.declareReport(id, 'Found it');
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(true);
    daemon.lifecycle.reportSeen(id);
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(false);
    expect(daemon.chatState.get(id)?.declaredStatus).toBeNull();
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(T0 + 60_000);
    daemon.shutdown();
  });

  it('opening the chat leaves a question standing', async () => {
    const { daemon, id } = await chat();
    await daemon.snooze.set(id, T0 + 60_000);
    daemon.decisions.post(id, [
      { card: { kind: 'todo', title: 'Needs you', items: ['Which one?'] }, images: [] },
    ]);
    daemon.lifecycle.reportSeen(id);
    expect(daemon.stateEvent.build(id)?.snoozeShown).toBe(true);
    daemon.shutdown();
  });

  it('snoozing moves lastUpdated but not the time the row shows', async () => {
    let now = T0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-shown-'))),
      sdkBackend: createMockSdkBackend(),
      accountService: fakeAccountService(),
      emit: () => {},
      logger: pino({ level: 'silent' }),
      now: () => now,
      generateChatId: () => 'chat-1',
    });
    const id = await daemon.spawner.spawn({
      folder: realpathSync(mkdtempSync(join(tmpdir(), 'patch-shown-f-'))),
    });
    const before = daemon.stateEvent.build(id)!;
    now = T0 + 3_600_000;
    await daemon.snooze.set(id, now + 60_000);
    const after = daemon.stateEvent.build(id)!;
    expect(after.lastUpdated).toBeGreaterThan(before.lastUpdated);
    expect(after.lastActivityAt).toBe(before.lastActivityAt);
    daemon.shutdown();
  });
});
