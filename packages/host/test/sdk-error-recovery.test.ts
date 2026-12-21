// Recovery from SDK failures that used to end a chat silently.
//
// On 2026-08-26 nine queued app-update jobs were lost: each spawned chat threw
// "You've hit your limit · resets 5pm (UTC)" on its first turn, the rate-limit
// detector did not recognise that wording, and the generic error path dropped
// the turn. The tasks were left with no label, no comment and no worker, and
// nothing noticed for two days. These tests cover the three holes that made
// that possible.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SNOOZE_UNTIL_COMPLETE, type WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import { type SdkBackend, type SdkEnvelope } from '../src/sdkBackend.js';
import { lastOwed } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { refused } from './support/refused.js';

const silent = pino({ level: 'silent' });
const NOW = 1_700_000_000_000;

/** A backend whose first run throws `errMsg`; later runs replay `after`. */
function throwingOnce(
  errMsg: string,
  after: SdkEnvelope[] = [],
  limit?: import('../src/providers/claude/limits.js').LimitFacts,
): SdkBackend {
  let calls = 0;
  return withSessions({
    async *run() {
      calls++;
      if (calls === 1) throw limit ? new TurnFailedError(errMsg, limit) : refused(errMsg);
      for (const ev of after) yield ev;
    },
  });
}

/** A backend that never succeeds, and counts how often it was asked to. */
function alwaysThrows(errMsg: string): { backend: SdkBackend; calls: () => number } {
  let calls = 0;
  return {
    backend: withSessions({
      async *run() {
        calls++;
        throw refused(errMsg);
      },
    }),
    calls: () => calls,
  };
}

/** `limited` gives the host the one account a stated limit can mark, so the turn can wait on it. */
function makeHost(backend: SdkBackend, tag: string, limited = false) {
  const home = mkdtempSync(join(tmpdir(), `patch-${tag}-`));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), `patch-${tag}-f-`)));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: `d-${tag}`,
    metaStore,
    sdkBackend: withSessions(backend),
    ...(limited
      ? withAvailability(
          fakeAccountService({
            resolveCredential: async () => ({
              ok: true as const,
              accessToken: 'tok',
              accountId: 'a1',
            }),
          }),
          { accounts: ['a1'], now: () => NOW },
        )
      : withAvailability(fakeAccountService())),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW,
    generateChatId: () => `chat-${tag}-${++id}`,
  });
  return { daemon, folder, events, metaStore };
}

function resumingAt(events: WireEvent[], chatId: string): number | null {
  return lastOwed(events, chatId)?.resumeAt ?? null;
}

// The exact string the SDK threw on 2026-08-26, copied from the host log.
const REAL_LIMIT = "Claude Code returned an error result: You've hit your limit · resets 5pm (UTC)";

describe('a usage limit is recognised from its structured fields', () => {
  it('arms an auto-resume instead of discarding the turn', async () => {
    const { daemon, folder, events } = makeHost(
      throwingOnce(
        REAL_LIMIT,
        [
          { type: 'assistant', content: 'resumed' },
          { type: 'result', sessionId: 's1' },
        ] as SdkEnvelope[],
        { kind: 'rate_limit', status: 'rejected', resetsAt: NOW + 3_600_000 },
      ),
      'structured',
      true,
    );
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'do the task' });
    await new Promise((r) => setTimeout(r, 40));

    expect(resumingAt(events, chatId)).toBeGreaterThan(NOW);
    // Waiting for credit: not dead, not failed.
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(daemon.sessionTurns.waitOf(chatId)?.reason.kind).toBe('limit');
    daemon.shutdown();
  });

  it('is not recognised from wording alone: the same sentence with no fields is a plain failure', async () => {
    const { daemon, folder, events } = makeHost(throwingOnce(REAL_LIMIT), 'prose');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'go' });
    await new Promise((r) => setTimeout(r, 40));
    expect(resumingAt(events, chatId) ?? null).toBeNull();
    daemon.shutdown();
  });
});

describe('a failed turn is failed, with the provider’s error', () => {
  it('runs once, settles errored with the provider’s text, and is not sent again', async () => {
    const { backend, calls } = alwaysThrows('the SDK stream held a message it could not read');
    const { daemon, folder, events, metaStore } = makeHost(backend, 'failed');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'flaky' });
    await new Promise((r) => setTimeout(r, 200));
    expect(calls()).toBe(1);
    expect(daemon.chatState.get(chatId)?.activity).toBe('errored');
    expect(metaStore.read(chatId)?.lastError?.message).toContain(
      'the SDK stream held a message it could not read',
    );
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
    expect(lastOwed(events, chatId)).toBeNull();
    daemon.shutdown();
  });
});

describe('an "until complete" snooze ends on a failed turn', () => {
  it('ends with the error', async () => {
    const { backend } = alwaysThrows('the SDK refused the request: invalid options');
    const { daemon, folder } = makeHost(backend, 'snz-fail');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'never works' });
    console.log('PRE', daemon.chatState.get(chatId)?.activity);
    await daemon.snooze.set(chatId, SNOOZE_UNTIL_COMPLETE);
    console.log(
      'POST',
      daemon.chatState.get(chatId)?.activity,
      daemon.chatState.get(chatId)?.snoozedUntil,
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(daemon.chatState.get(chatId)?.snoozedUntil).toBe(null);
    expect(daemon.chatState.get(chatId)!.snoozeRecords.at(-1)!.outcome.kind).toBe('errored');
    daemon.shutdown();
  });
});

describe('why a chat died survives the host that killed it', () => {
  it('persists lastError for a generic sdk_error, not just an invalid session', async () => {
    const { daemon, folder, metaStore } = makeHost(throwingOnce('kaboom'), 'persist');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'boom' });
    await new Promise((r) => setTimeout(r, 40));
    daemon.shutdown();

    // Read it back the way a restarted host would.
    const meta = metaStore.read(chatId);
    expect(meta?.lastError?.code).toBe('sdk_error');
    expect(meta?.lastError?.message).toContain('kaboom');
  });
});

describe('a restart mid-wait does not lose the turn', () => {
  it('persists a turn parked for a rate-limit reset, so the next host resumes it', async () => {
    // A 5-hour limit holds a turn for hours and every deploy restarts the host inside that window,
    // so the turn is owed in the ledger on disk, which is what the next host reads.
    const { daemon, folder, metaStore } = makeHost(
      throwingOnce(REAL_LIMIT, [], {
        kind: 'rate_limit',
        status: 'rejected',
        resetsAt: NOW + 3_600_000,
      }),
      'park',
      true,
    );
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'owed work' });
    await new Promise((r) => setTimeout(r, 40));

    expect(daemon.sessionTurns.owes(chatId)).toBe(true);
    expect(metaStore.read(chatId)?.lastError).toBeUndefined();
    daemon.shutdown();
  });
});

describe('a session the SDK aborted unasked waits and is never re-sent', () => {
  function abortErr(): Error {
    const e = new Error('Request was aborted');
    e.name = 'AbortError';
    return e;
  }

  it('the original prompt is not sent again, and the turn waits rather than failing', async () => {
    const prompts: string[] = [];
    const backend: SdkBackend = withSessions({
      async *run(opts: { prompt: unknown }) {
        prompts.push(typeof opts.prompt === 'string' ? opts.prompt : JSON.stringify(opts.prompt));
        throw abortErr();
      },
    });
    const { daemon, folder } = makeHost(backend, 'abort1');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'hung scan' });
    await new Promise((r) => setTimeout(r, 150));
    expect(prompts.filter((p) => p === 'hung scan')).toHaveLength(1);
    expect(daemon.chatState.get(chatId)?.lastError ?? undefined).toBeUndefined();
    expect(daemon.sessionTurns.waitOf(chatId)?.reason.kind).toBe('outage');
    daemon.shutdown();
  });
});
