// A turn parked on a limit, carried across a host restart (spec/10 § Limits,
// spec/12 § Limits and sign-in).
//
// 20 Nov 2026, the Mac. A chat parked at 19:39 (limitNext other_account) was
// still parked when the host self-updated at 23:02, though its account had had
// credit since 20:30. The restart put the park back but armed nothing, so only a
// usage reading could have woken it, and none came; and the host's frames no
// longer carried the limit, so the server read the chat as idle while the host
// still owed its turn.
//
// A restored park now reports the same hold as a live one (`limitHold`), and
// once the accounts are known it is released when its stated reset has passed, or
// its reset re-armed when that is still ahead. Credit alone releases nothing.

import { lastFacts } from './serverView.js';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { limitError } from './limitErrors.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const LIMIT = "Claude Code returned an error result: You've hit your session limit";

interface Provider {
  limited: boolean;
  ran: string[];
}

function backend(p: Provider): SdkBackend {
  return withSessions({
    run: (opts): AsyncGenerator<SdkEnvelope> =>
      (async function* () {
        p.ran.push(opts.prompt);
        if (p.limited) throw limitError(LIMIT, { resetsAt: Date.now() + 3_600_000 });
        yield { type: 'assistant', content: 'done', raw: {} };
        yield { type: 'result', sessionId: 's-1', content: 'done', raw: {} };
      })(),
  });
}

function host(
  home: string,
  p: Provider,
  opts: {
    outOfCredit?: () => boolean;
    resetsAt?: () => number | undefined;
  } = {},
) {
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend(p),
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'work' }),
      nextAfterExhausted: () => undefined,
      hostOutOfCredit: opts.outOfCredit ?? (() => true),
      limitInfo: () => ({
        label: 'work',
        scope: 'session',
        ...(opts.resetsAt?.() !== undefined ? { resetsAt: opts.resetsAt()! } : {}),
      }),
    }),
    emit: (e) => events.push(e),
    logger: silent,
    generateChatId: () => 'chat-parked',
  });
  const lastState = () =>
    events
      .filter((e): e is Extract<WireEvent, { type: 'chat.state' }> => e.type === 'chat.state')
      .at(-1);
  return { daemon, events, lastState, owed: (chatId: string) => lastFacts(events, chatId)?.owed };
}

const until = async (done: () => boolean, ms = 3000): Promise<void> => {
  for (let i = 0; i < ms / 20 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
};

/**
 * Park a chat on a limit whose reset is `resetsAt`, then stop that host. A number is an absolute
 * time; a function is given the moment of parking, so a reset meant to be "a little ahead" is
 * measured from the park and not from before the (load-dependent) work of getting there.
 */
async function parkThenRestart(reset: number | ((parkedAt: number) => number)) {
  let resetsAt = typeof reset === 'number' ? reset : 0;
  const home = mkdtempSync(join(tmpdir(), 'patch-restored-park-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-restored-park-f-')));
  const p: Provider = { limited: true, ran: [] };
  const first = host(home, p, { resetsAt: () => resetsAt });
  if (typeof reset === 'function') resetsAt = reset(Date.now());
  const chatId = await first.daemon.spawner.spawn({ folder });
  await first.daemon.pump.sendInput({ chatId, message: 'the owed turn', localId: 'l1' });
  expect(first.owed(chatId)).toMatchObject({
    accountId: 'work',
    scope: 'session',
    resetsAt,
  });
  first.daemon.shutdown();
  p.ran.length = 0;
  return { home, chatId, p, resetsAt };
}

describe('a park carried across a restart', () => {
  it('reports the same hold after the restart as before it', async () => {
    const resetsAt = Date.now() + 3_600_000;
    const { home, chatId, p } = await parkThenRestart(resetsAt);
    const second = host(home, p);
    second.daemon.startup.hydrate();
    // What the host says of the chat when it announces it to the server.
    (second.daemon as unknown as { emitState(id: string): void }).emitState(chatId);
    expect(second.owed(chatId)).toMatchObject({
      accountId: 'work',
      scope: 'session',
      resetsAt,
      next: 'resume_at_reset',
    });
    second.daemon.shutdown();
  });

  it('is released when its stated reset has already passed', async () => {
    const { home, chatId, p } = await parkThenRestart(Date.now() + 200);
    await new Promise((r) => setTimeout(r, 300));
    p.limited = false;
    const second = host(home, p, { outOfCredit: () => true });
    second.daemon.startup.hydrate();
    expect(second.daemon.parks.releaseRestored().released).toEqual([chatId]);
    await until(() => p.ran.length > 0);
    expect(p.ran).toEqual(['the owed turn']);
    second.daemon.shutdown();
  });

  it('with its reset ahead, re-arms the reset and is released at it', async () => {
    const { home, chatId, p, resetsAt } = await parkThenRestart((at) => at + 2000);
    p.limited = false;
    const second = host(home, p, { outOfCredit: () => true });
    second.daemon.startup.hydrate();
    expect(second.daemon.parks.releaseRestored()).toEqual({ released: [], armed: [chatId] });
    // The re-armed reset is what the chat says it resumes at.
    expect(second.owed(chatId)?.resumeAt).toBe(resetsAt);
    await new Promise((r) => setTimeout(r, 200));
    expect(p.ran).toEqual([]);
    await until(() => p.ran.length > 0, 6000);
    expect(p.ran).toEqual(['the owed turn']);
    second.daemon.shutdown();
  });

  it('a park whose route has credit once the accounts are known is released at once, reset ahead or not', async () => {
    const { home, chatId, p } = await parkThenRestart(Date.now() + 3_600_000);
    p.limited = false;
    const second = host(home, p, { outOfCredit: () => false });
    second.daemon.startup.hydrate();
    expect(second.daemon.parks.releaseRestored().armed).toEqual([chatId]);
    await until(() => p.ran.length > 0);
    expect(p.ran).toEqual(['the owed turn']);
    second.daemon.shutdown();
  });

  it('a park whose route still has no credit stays parked until its reset', async () => {
    const { home, p } = await parkThenRestart(Date.now() + 3_600_000);
    const second = host(home, p, { outOfCredit: () => true });
    second.daemon.startup.hydrate();
    second.daemon.parks.releaseRestored();
    await new Promise((r) => setTimeout(r, 100));
    expect(p.ran).toEqual([]);
    second.daemon.shutdown();
  });
});
