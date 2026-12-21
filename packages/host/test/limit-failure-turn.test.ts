// The error boundary, for a failure patch states itself (spec/12 § A turn only
// dies for a reason someone chose).
//
// The park path (auto-resume on) already emitted no `chat.error` at all. With it
// OFF the same failure fell through to the generic tail, which put the
// provider's whole sentence into `chat.error`, into `chat_state.lastError` and
// into `meta.json` — from where it reached the transcript, `patch_peek` and the
// run log of every job whose chat died on it. Reported twice, once in patch's
// words and once in Anthropic's.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatErrorEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { lastOwed } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { refused } from './support/refused.js';

const NOW = 1_700_000_000_000;
const RESETS_AT = NOW + 3 * 3_600_000;

const PROVIDER_SENTENCE =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'raise it at claude.ai/settings/usage?from=cc_cli_limit_message · your weekly ' +
  'limit resets Sep 15, 4am (UTC)';

/** Throws on the first run; succeeds after that, so a re-send is observable. */
function failingBackend(runs: { n: number; prompts: string[] }, err: () => Error): SdkBackend {
  return withSessions({
    run: (o): AsyncGenerator<SdkEnvelope> => {
      runs.n += 1;
      runs.prompts.push(String(o.prompt));
      const first = runs.n === 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (first) throw err();
        yield { type: 'assistant', content: 'done', raw: {} };
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  });
}

function setup(opts: { err: () => Error; autoResume?: boolean; accountBlocked?: boolean }) {
  const home = mkdtempSync(join(tmpdir(), 'patch-limitprose-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-limitprose-f-')));
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const logs: string[] = [];
  const runs = { n: 0, prompts: [] as string[] };
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: failingBackend(runs, opts.err),
    ...withAvailability(
      fakeAccountService({
        resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
        // The probe's reading of the account the turn ran on; absent when it is not blocked.
        limitInfo: () =>
          opts.accountBlocked === false
            ? undefined
            : { label: 'Default', scope: 'week' as const, resetsAt: RESETS_AT },
      }),
      { accounts: ['a1'], now: () => NOW },
    ),
    emit: (e) => events.push(e),
    logger: pino({ level: 'trace' }, { write: (s: string) => logs.push(s) }),
    now: () => NOW,
    generateChatId: () => 'chat-1',
  });
  return { daemon, events, logs, folder, metaStore, runs };
}

const statedLimit = (): TurnFailedError =>
  new TurnFailedError(PROVIDER_SENTENCE, {
    kind: 'rate_limit',
    status: 'rejected',
    rateLimitType: 'seven_day',
    resetsAt: RESETS_AT,
  });

const errorsIn = (events: WireEvent[]): ChatErrorEvent[] =>
  events.filter((e): e is ChatErrorEvent => e.type === 'chat.error');

describe('a limit failure', () => {
  it('is a wait, so it says nothing as an error, in patch’s words or the provider’s', async () => {
    const { daemon, events, folder } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(errorsIn(events)).toHaveLength(0);
    daemon.shutdown();
  });

  it('publishes the structured block, so there IS something in its place', async () => {
    // Removing the sentence and replacing it with nothing would be the worse
    // bug: the bubble is the whole reason the sentence is not needed, and it
    // used to be gated on a resume time that this path never sets.
    const { daemon, events, folder } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    const last = lastOwed(events);
    expect(last?.resumeAt).toBe(RESETS_AT);
    expect(last?.scope).toBe('week');
    expect(last?.accountLabel).toBe('Default');
    expect(last?.resetsAt).toBe(RESETS_AT);
    // The provider's sentence, kept where a diagnosis needs it.
    expect(last?.message).toContain('spend limit');
    daemon.shutdown();
  });

  it('records no error for a restart to read back, and keeps the provider’s sentence in the log', async () => {
    const { daemon, folder, metaStore, logs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(metaStore.read(chatId)?.lastError).toBeUndefined();
    // The log — the one place a diagnosis is done — has it in full.
    expect(logs.join('\n')).toContain('cc_cli_limit_message');
    daemon.shutdown();
  });

  it('leaves the turn owed, and off the generic retry ladder', async () => {
    // Three attempts a minute apart at a window that resets in hours only fail
    // three more times, each one reporting itself everywhere again.
    const { daemon, folder, logs, runs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(logs.join('\n')).not.toContain('scheduling retry');
    expect(runs.n).toBe(1);
    expect(daemon.sessionTurns.owes(chatId)).toBe(true);
    daemon.shutdown();
  });

  it('runs the owed turn when the reader presses Try now', async () => {
    const { daemon, folder, runs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(daemon.sessionTurns.resumeNow(chatId)).toBe(true);
    for (let i = 0; i < 20 && runs.n < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(runs.n).toBe(2);
    daemon.shutdown();
  });

  it('runs the owed turn on the new model when the model is changed with retry', async () => {
    const { daemon, folder, runs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    await daemon.settings.setModel(chatId, 'openai/gpt-5', { retry: true });
    for (let i = 0; i < 20 && runs.n < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(runs.n).toBe(2);
    expect(daemon.chatState.get(chatId)?.model).toBe('openai/gpt-5');
    daemon.shutdown();
  });

  it('delivers the owed turn on the new model when the model is changed with retry', async () => {
    // The limit refused the turn before the provider took it, so the new model
    // is given the message itself — under the entry the chat already shows.
    const { daemon, folder, runs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    await daemon.settings.setModel(chatId, 'openai/gpt-5', { retry: true });
    for (let i = 0; i < 20 && runs.n < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(runs.prompts[1]).toBe('go');
    daemon.shutdown();
  });

  it('re-sends the bare message on Try now, which changes no model', async () => {
    const { daemon, folder, runs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    daemon.sessionTurns.resumeNow(chatId);
    for (let i = 0; i < 20 && runs.n < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(runs.prompts[1]).toBe('go');
    daemon.shutdown();
  });

  it('does not run the owed turn when the model is changed without retry', async () => {
    const { daemon, folder, runs } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    await daemon.settings.setModel(chatId, 'openai/gpt-5');
    await new Promise((r) => setTimeout(r, 100));
    expect(runs.n).toBe(1);
    daemon.shutdown();
  });

  it('says nothing structured about a chat that never hit a limit', () => {
    const { daemon } = setup({ err: statedLimit });
    expect(daemon.sessionTurns.resumeNow('chat-nope')).toBe(false);
    daemon.shutdown();
  });
});

describe('a failure patch has no structured account of', () => {
  it('keeps its real message, in full', async () => {
    const { daemon, events, folder } = setup({
      err: () => refused('Error: the SDK stream held a message it could not read'),
      accountBlocked: false,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    const errs = errorsIn(events);
    expect(errs).toHaveLength(1);
    expect(errs[0]?.error.message).toContain('could not read');
    expect(lastOwed(events)).toBeNull();
    daemon.shutdown();
  });
});

describe('a limit failure that IS parked', () => {
  it('still emits no error at all — the pause is the report', async () => {
    const { daemon, events, folder } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(errorsIn(events)).toHaveLength(0);
    const last = lastOwed(events);
    expect(last?.resumeAt).toBe(RESETS_AT);
    expect(last?.scope).toBe('week');
    daemon.shutdown();
  });
});

describe('a limit failure that waits for credit', () => {
  it('leaves the chat idle, not errored: it is waiting, nothing failed', async () => {
    const { daemon, events, folder } = setup({ err: statedLimit });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(lastOwed(events)?.resumeAt).toBe(RESETS_AT);
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(errorsIn(events)).toHaveLength(0);
    daemon.shutdown();
  });
});
