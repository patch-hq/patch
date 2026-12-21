// A chat waiting for credit is released by credit on an account ITS route may use: a chat pinned to a spent
// account stays parked while another account has credit, and an Automatic chat goes on.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-credit-wait-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-credit-wait-f-')));
  const ran: string[] = [];
  const spent = new Set<string>(['auto', 'pinned']);
  let n = 0;
  const backend: SdkBackend = withSessions({
    run(opts): AsyncGenerator<SdkEnvelope> {
      ran.push(opts.chatId ?? '');
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (spent.has(opts.chatId ?? '')) {
          throw new TurnFailedError('limit', { kind: 'rate_limit', status: 'rejected' });
        }
        yield { type: 'assistant', content: 'ok', raw: {} };
        yield { type: 'result', sessionId: 's', content: 'ok', raw: {} };
      }
      return gen();
    },
  });
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend,
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      nextAfterExhausted: () => undefined,
      // Each chat's own route: the pinned chat's is its account alone, which stays spent.
      hostOutOfCredit: (chat) =>
        spent.has(chat.preferredAccountId === undefined ? 'auto' : 'pinned'),
    }),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    now: () => NOW,
    generateChatId: () => ['auto', 'pinned'][n++]!,
  });
  return { daemon, folder, ran, spent };
}

describe('credit seen while chats wait for it', () => {
  it('releases only the chats whose own route has credit', async () => {
    const { daemon, folder, ran, spent } = setup();
    const auto = await daemon.spawner.spawn({ folder });
    const pinned = await daemon.spawner.spawn({ folder, preferredAccountId: 'work' });
    await daemon.pump.sendInput({ chatId: auto, message: 'go', localId: 'L1' });
    await daemon.pump.sendInput({ chatId: pinned, message: 'go', localId: 'L2' });
    expect(daemon.parks.waitingOnCredit(auto)).toBe(true);
    expect(daemon.parks.waitingOnCredit(pinned)).toBe(true);

    // An account other than the pin returns: the Automatic chat may use it, the pinned one may not.
    spent.delete(auto);
    expect(daemon.parks.creditSeen()).toBe(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(ran.filter((c) => c === auto)).toHaveLength(2);
    expect(ran.filter((c) => c === pinned)).toHaveLength(1);
    expect(daemon.parks.waitingOnCredit(auto)).toBe(false);
    expect(daemon.parks.waitingOnCredit(pinned)).toBe(true);

    // The pinned account itself returns: now it goes on too.
    spent.delete(pinned);
    expect(daemon.parks.creditSeen()).toBe(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(ran.filter((c) => c === pinned)).toHaveLength(2);
    expect(daemon.parks.waitingOnCredit(pinned)).toBe(false);
    daemon.shutdown();
  });
});

describe('a snoozed chat that parks for credit', () => {
  it('leaves its snooze and says why', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.snooze.set(chatId, NOW + 3_600_000);
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'L3' });
    expect(daemon.parks.waitingOnCredit(chatId)).toBe(true);
    expect(daemon.chatState.get(chatId)?.snoozedUntil).toBeNull();
    expect(JSON.stringify(daemon.chatLog.read(chatId))).toContain(
      'Snooze ended: it is waiting for credit.',
    );
    daemon.shutdown();
  });
});
