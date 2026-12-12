// A turn that meets a limit is held owed, and said in the host's facts (spec/12 § Limits and
// sign-in): the account it ran on, the pool, the stated reset and the
// provider's own words. The server reads the account's state to decide whether
// the chat is paused, waiting for sign-in or out of credit; the host's frame
// says what it holds (`owed`: the limit and what releases it).

import { lastFacts, lastOwed } from './serverView.js';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { limitError } from './limitErrors.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const NOW = Date.UTC(2023, 10, 14, 12, 0, 0);
const RESET = NOW + 2 * 3_600_000;
const LIMIT = 'Claude Code returned an error result: Session limit reached';

function setup(resetsAt: number | undefined) {
  const home = mkdtempSync(join(tmpdir(), 'patch-limit-fact-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-limit-fact-f-')));
  const events: WireEvent[] = [];
  const backend: SdkBackend = withSessions({
    run: (): AsyncGenerator<SdkEnvelope> => {
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        throw limitError(LIMIT);
        yield { type: 'result', raw: {} };
      }
      return gen();
    },
  });
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(backend),
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      nextAfterExhausted: () => undefined,
      hostOutOfCredit: () => true,
      limitInfo: () => ({
        label: 'Work',
        scope: 'session',
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      }),
    }),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW,
    generateChatId: () => 'chat-fact',
  });
  daemon.parks.setLimitBehaviour('resume_at_reset');
  return { daemon, events, folder };
}

describe('a turn that meets a limit is held owed, and the host’s facts say so', () => {
  it('carries the account, pool, reset and the provider words, and the host holds the turn', async () => {
    const { daemon, events, folder } = setup(RESET);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(lastFacts(events, chatId)?.owed).toMatchObject({
      accountId: 'a1',
      scope: 'session',
      resetsAt: RESET,
      message: LIMIT,
    });
    expect(lastOwed(events)?.next).toBe('resume_at_reset');
    daemon.shutdown();
  });

  it('states no reset where none was stated', async () => {
    const { daemon, events, folder } = setup(undefined);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    const limit = lastFacts(events, chatId)?.owed;
    expect(limit).toMatchObject({ accountId: 'a1', message: LIMIT });
    expect(limit?.resetsAt).toBeUndefined();
    expect(lastOwed(events)?.next).toBe('ask');
    daemon.shutdown();
  });
});
