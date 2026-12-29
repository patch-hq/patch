// A spent account in the real turn path: the refusal is handed to the accounts, Q1 names the next one, and
// the turn goes again on it. A turn gets one go on each account, then waits (spec/12 § Limits).

import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { messageUuid } from '../src/session/ledger.js';
import { limitError } from './limitErrors.js';
import {
  fakeAccountService,
  testAccountState,
  withAvailability,
} from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const NOW = 1_700_000_000_000;
const SPEND_LIMIT =
  "Claude Code returned an error result: You've hit your monthly spend limit · your weekly limit resets 8pm (UTC)";

/** Each run does what the script says: 'spent' hits the limit after a word, 'refused' before any, 'crash' dies of something unstated, 'ok' completes. */
function setup(script: Array<'spent' | 'refused' | 'crash' | 'ok'>) {
  const home = mkdtempSync(join(tmpdir(), 'patch-failover-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-f-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  const ranOn: Array<string | undefined> = [];
  const prompts: string[] = [];
  const modes: Array<string | undefined> = [];
  const leftOut: Array<readonly string[] | undefined> = [];
  const backend: SdkBackend = withSessions({
    run: (o): AsyncGenerator<SdkEnvelope> => {
      prompts.push(String(o.prompt));
      modes.push(o.permissionMode);
      leftOut.push(o.leaveOut);
      const step = script[prompts.length - 1] ?? 'ok';
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (step === 'refused') throw limitError(SPEND_LIMIT);
        yield { type: 'assistant', content: 'working', raw: {} };
        if (step === 'spent') throw limitError(SPEND_LIMIT);
        if (step === 'crash') throw new Error('something nobody named');
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  });
  const state = testAccountState(['a1', 'a2'], { now: () => NOW });
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend,
    ...withAvailability(
      fakeAccountService({
        resolveCredential: async (_model, turn) => {
          ranOn.push(turn?.chosenAccountId);
          return { ok: true as const, accessToken: 'tok', accountId: turn?.chosenAccountId };
        },
        label: (id) => id,
        spent: (id) => ({ spent: id === 'a1' }),
      }),
      { state, now: () => NOW },
    ),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW,
    generateChatId: () => 'chat-1',
  });
  return { daemon, events, folder, ranOn, prompts, modes, leftOut, state };
}

/** The turn has ended or is waiting, and nothing is still being worked. */
const settled = (daemon: Daemon, chatId: string) =>
  vi.waitFor(
    () => {
      const t = daemon.sessionTurns;
      expect(
        t.isWorking(chatId) === false && (!t.owes(chatId) || t.waitOf(chatId) !== undefined),
      ).toBe(true);
    },
    { timeout: 4000 },
  );

const userBubbles = (events: WireEvent[]) =>
  events.filter((e) => e.type === 'chat.message' && (e as { role?: string }).role === 'user');

describe('a spent account moves the chat on and the turn runs again', () => {
  it('runs the turn again on the next account, sending the message once', async () => {
    const { daemon, events, folder, ranOn, prompts } = setup(['spent', 'ok']);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await settled(daemon, chatId);
    expect(ranOn).toEqual(['a1', 'a2']);
    expect(prompts).toEqual(['go', 'go']);
    expect(userBubbles(events)).toHaveLength(1);
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(daemon.chatState.get(chatId)?.status).not.toBe('errored');
    daemon.shutdown();
  });

  it('answers a message refused in a chat that already has a session', async () => {
    const { daemon, events, folder, ranOn, prompts, leftOut } = setup(['ok', 'refused', 'ok']);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await settled(daemon, chatId);
    void daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await vi.waitFor(() => expect(prompts).toEqual(['one', 'two', 'two']));
    await settled(daemon, chatId);
    expect(ranOn).toEqual(['a1', 'a2']);
    // The session holds the refused copy: the process that takes the message again is told to leave it out.
    expect(leftOut).toEqual([undefined, undefined, [messageUuid('L2')]]);
    expect(userBubbles(events)).toHaveLength(2);
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    daemon.shutdown();
  });

  it('says the switch once', async () => {
    const { daemon, events, folder } = setup(['spent', 'ok']);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await settled(daemon, chatId);
    const switches = events.filter(
      (e) =>
        e.type === 'chat.message' &&
        (e as { line?: { type?: string } }).line?.type === 'account_switch',
    );
    expect(switches).toHaveLength(1);
    daemon.shutdown();
  });

  it('gives up after one go on each account: it waits for the reset instead of going round', async () => {
    const { daemon, folder, ranOn } = setup(['spent', 'spent', 'ok']);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await settled(daemon, chatId);
    expect(ranOn).toEqual(['a1', 'a2']);
    expect(daemon.sessionTurns.waitOf(chatId)?.reason.kind).toBe('limit');
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    daemon.shutdown();
  });
});

describe('a failure that is not about credit does not spend an account', () => {
  it('ends the turn with its own error and marks nothing', async () => {
    const { daemon, events, folder, state } = setup(['crash']);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await settled(daemon, chatId);
    expect(state.ledger.entries()).toEqual([]);
    expect(events.filter((e) => e.type === 'chat.error')).toHaveLength(1);
    expect(daemon.chatState.get(chatId)?.activity).toBe('errored');
    daemon.shutdown();
  });
});

describe('a restricted turn carried on to the next account', () => {
  it('is still restricted there', async () => {
    const { daemon, folder, ranOn, modes } = setup(['spent', 'ok']);
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.permissionMode.set(chatId, 'bypassPermissions');
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', restricted: true });
    await settled(daemon, chatId);
    expect(ranOn).toEqual(['a1', 'a2']);
    expect(modes).toEqual(['auto', 'auto']);
    expect(daemon.permissionMode.restrictedNow(chatId)).toBe(true);
    daemon.shutdown();
  });
});
