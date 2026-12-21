// An agent's `patch_send_to` landing in a hidden or archived chat brings it
// back to the main list (spec/04 § Hidden, § Lifecycle); a snoozed chat runs it
// in the background and stays snoozed (§ Snooze). Host sends that are not an
// agent writing (a self-wake, a job tick) leave it where it was.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;

const backend: SdkBackend = withSessions({
  run: async function* () {
    yield { type: 'assistant', content: 'ok', sessionId: 's' };
    yield { type: 'result', sessionId: 's' };
  },
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-sendto-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sendto-f-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    now: () => NOW,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, folder, metaStore };
}

const tick = () => new Promise((r) => setTimeout(r, 30));

describe('patch_send_to returns a chat to the main view', () => {
  it('leaves a hidden chat hidden', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    await daemon.admission.submitInput({
      chatId,
      message: 'hi',
      localId: 'L1',
      origin: 'machine',
      fromAgent: true,
    });
    await tick();
    expect(daemon.chatState.get(chatId)?.hidden).toBe(true);
    expect(metaStore.read(chatId)?.hidden).toBe(true);
  });

  it('leaves a snooze alone: another agent writing is not the user', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.snooze.set(chatId, NOW + 3_600_000);
    await daemon.admission.submitInput({
      chatId,
      message: 'hi',
      localId: 'L1',
      origin: 'machine',
      fromAgent: true,
    });
    await tick();
    expect(daemon.chatState.get(chatId)?.snoozedUntil).toBe(NOW + 3_600_000);
    expect(metaStore.read(chatId)?.snoozedUntil).toBe(NOW + 3_600_000);
    daemon.shutdown();
  });

  it('un-archives an archived hidden chat but keeps it hidden', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    await daemon.lifecycle.setArchived(chatId, true);
    await daemon.admission.submitInput({
      chatId,
      message: 'hi',
      localId: 'L1',
      origin: 'machine',
      fromAgent: true,
    });
    await tick();
    expect(daemon.chatState.get(chatId)?.status).toBe('active');
    expect(daemon.chatState.get(chatId)?.hidden).toBe(true);
  });

  it('a host send that is not an agent writing leaves hidden and snoozed alone', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    await daemon.snooze.set(chatId, NOW + 3_600_000);
    await daemon.intake.sendInput({ chatId, message: 'tick', localId: 'L1', origin: 'machine' });
    await tick();
    expect(daemon.chatState.get(chatId)?.hidden).toBe(true);
    expect(daemon.chatState.get(chatId)?.snoozedUntil).toBe(NOW + 3_600_000);
    daemon.shutdown();
  });
});
