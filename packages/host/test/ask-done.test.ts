// Done on a patch_ask_human (spec/04 § Current status): the ask clears, the
// agent is told (user path), and the chat the ask showed drops back into its snooze.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const T0 = 1_700_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function gated() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const backend: SdkBackend = withSessions({
    run: async function* () {
      await gate;
      yield { type: 'assistant', content: 'ok', sessionId: 's' };
      yield { type: 'result', sessionId: 's' };
    },
  });
  return { backend, release };
}

async function snoozedThenAsked(task: string) {
  const { backend, release } = gated();
  const home = mkdtempSync(join(tmpdir(), 'patch-askdone-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-askdone-f-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => T0,
    generateChatId: () => `chat-${++id}`,
  });
  const chatId = await daemon.spawner.spawn({ folder });
  void daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'user' });
  await sleep(20);
  await daemon.snooze.set(chatId, SNOOZE_UNTIL_COMPLETE);
  await daemon.lifecycle.declareStatus(chatId, 'question', task);
  await sleep(20);
  return { daemon, chatId, release };
}

describe('resolveAsk', () => {
  it('the ask shows the snoozed chat without ending the snooze; the agent clearing it drops it back', async () => {
    const { daemon, chatId, release } = await snoozedThenAsked('plug the drive in');
    const st = daemon.chatState.get(chatId)!;
    expect(st.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    expect(daemon.stateEvent.build(chatId)?.snoozeShown).toBe(true);

    await daemon.lifecycle.resolveAsk(chatId, 'agent');
    expect(st.declaredStatus).toBe(null);
    expect(st.statusKind).toBe(null);
    expect(st.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    expect(daemon.stateEvent.build(chatId)?.snoozeShown).toBe(false);
    release();
    daemon.shutdown();
  });

  it('the user pressing Done clears the ask, sends an explicit "user says they have done this" message and the chat drops back into its snooze', async () => {
    const { daemon, chatId, release } = await snoozedThenAsked('plug the drive in');
    const send = vi.spyOn(daemon.intake, 'sendInput');
    await daemon.lifecycle.resolveAsk(chatId, 'user');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId,
        message:
          'The user says they have done this: plug the drive in. Check it has taken effect, then continue.',
        origin: 'machine',
      }),
    );
    const st = daemon.chatState.get(chatId)!;
    expect(st.declaredStatus).toBe(null);
    expect(st.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    release();
    daemon.shutdown();
  });

  it('the user rejecting sends "Rejected: <task>"', async () => {
    const { daemon, chatId, release } = await snoozedThenAsked('plug the drive in');
    const send = vi.spyOn(daemon.intake, 'sendInput');
    await daemon.lifecycle.resolveAsk(chatId, 'user', true);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId,
        message: 'Rejected: plug the drive in',
        origin: 'machine',
      }),
    );
    release();
    daemon.shutdown();
  });

  it('refuses when nothing is outstanding', async () => {
    const { daemon, chatId, release } = await snoozedThenAsked('x');
    await daemon.lifecycle.resolveAsk(chatId, 'agent');
    await expect(daemon.lifecycle.resolveAsk(chatId, 'user')).rejects.toThrow(
      /not waiting on an action/,
    );
    release();
    daemon.shutdown();
  });
});
