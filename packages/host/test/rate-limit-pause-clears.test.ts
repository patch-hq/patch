// Lifting a usage-limit pause has to reach the surface, or the reader is left
// pressing a control the host retired hours ago.
//
// Reported as "try now on usage out does nothing": nine presses of Try now on
// one chat, every one of them logged `manual resume from a usage-limit pause
// {"resumed": false}`. The host had nothing parked for that chat — the pause
// had already been lifted, silently, on a path that emits no `chat.state`. The
// bubble (and its live button) is drawn from `chat.state` alone, so it stayed on
// screen for a pause that no longer existed, and the button stayed dead.

import { describe, expect, it, vi, afterEach } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { asServerSees, lastOwed } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;
const RESETS_AT = NOW + 3 * 3_600_000;

const PROVIDER_SENTENCE =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'your weekly limit resets Sep 15, 4am (UTC)';

const statedLimit = (): TurnFailedError =>
  new TurnFailedError(PROVIDER_SENTENCE, {
    kind: 'rate_limit',
    status: 'rejected',
    rateLimitType: 'seven_day',
    resetsAt: RESETS_AT,
  });

/** Throws on the first run; succeeds after that, so a re-send is observable. */
function failingBackend(runs: { n: number }): SdkBackend {
  return withSessions({
    run: (): AsyncGenerator<SdkEnvelope> => {
      runs.n += 1;
      const first = runs.n === 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (first) throw statedLimit();
        yield { type: 'assistant', content: 'done', raw: {} };
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  });
}

function setup(opts: { autoResume?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-rlpause-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-rlpause-f-')));
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const logs: string[] = [];
  const runs = { n: 0 };
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: failingBackend(runs),
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      limitInfo: () => ({ label: 'Default', scope: 'week' as const, resetsAt: RESETS_AT }),
    }),
    emit: (e) => events.push(e),
    logger: pino({ level: 'trace' }, { write: (s: string) => logs.push(s) }),
    now: () => NOW,
    generateChatId: () => 'chat-1',
  });
  daemon.parks.setLimitBehaviour(opts.autoResume === true ? 'other_account' : 'switch_provider');
  return { daemon, events, logs, folder, metaStore, runs };
}

const statesIn = (events: WireEvent[]): ChatStateEvent[] =>
  asServerSees(events).filter((e): e is ChatStateEvent => e.type === 'chat.state');

// The pause is one record (the owed turn's park), so a surface can no longer hold a
// pause the host has dropped. What remains to check is that the pause lifts when
// the timer fires or Try now is pressed, in every way those can end.
afterEach(() => {
  vi.useRealTimers();
});

describe('Try now on a chat with nothing parked', () => {
  it('clears the stale pause instead of doing nothing', async () => {
    const { daemon, events, logs, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    // First press runs the owed turn.
    expect(daemon.parks.resumeNow(chatId)).toBe(true);
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 20));

    // Second press: the turn is long gone, but the reader is still looking at
    // the bubble. This is the press that used to do nothing at all.
    events.length = 0;
    expect(daemon.parks.resumeNow(chatId)).toBe(false);
    expect(statesIn(events).at(-1), 'a press with nothing parked emitted no state').toBeDefined();
    expect(lastOwed(events)).toBeNull();
    // …and the log still says which of the two things happened.
    expect(logs.join('\n')).toContain('nothing to resume');
    daemon.shutdown();
  });

  it('still says nothing about a chat it has never heard of', () => {
    const { daemon, events } = setup();
    expect(daemon.parks.resumeNow('chat-nope')).toBe(false);
    expect(statesIn(events)).toHaveLength(0);
    daemon.shutdown();
  });
});
