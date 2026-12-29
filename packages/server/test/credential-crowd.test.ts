// A crowd of credential asks from one host against the real grant code (spec/10 § Credentials on a host):
// 8 go out at once and the rest wait, so what matters is when each one's clock starts and what one
// slow answer does to the places. Time is scaled: the broker's 30 s is `LIMIT` here.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { CredentialBroker, CredentialUnanswered } from '../../host/src/credentialBroker.js';
import { createServerAsks, type ServerAsks } from '../../host/src/server-asks.js';
import { SharedSettingsService } from '../src/shared-settings/service.js';
import { memoryKeyStore } from './helpers/key-store.js';
import { hostAsksWithNoHost } from './helpers/host-asks.js';

const LIMIT = 600;
const URL_SLOW = 'https://slow.example.com/mcp';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir: string;
let service: SharedSettingsService;
let broker: CredentialBroker;
let serverAsks: ServerAsks;
/** Round trip to the server, split either side of it. */
let netMs = 10;
/** What one renewal of an MCP sign-in takes at the server (its call to the provider). */
let renewMs = 0;
/** Answers sent while the link is down are lost. */
let linkUp = true;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-crowd-'));
  netMs = 10;
  renewMs = 0;
  linkUp = true;
  service = new SharedSettingsService({
    hostName: (id) => id,
    hostGone: (id) => `${id} is offline`,
    hostAsks: hostAsksWithNoHost(),
    dataDir: dir,
    keyStore: memoryKeyStore(dir),
    sendToHost: (_hostId, event: WireEvent) => {
      setTimeout(() => {
        if (linkUp && event.type === 'credential.response') broker.answer(event);
      }, netMs / 2);
    },
    hostProtocol: () => 21,
    onlineHostIds: () => [],
    chatHost: () => 'd1',
    broadcast: () => undefined,
    validateClaude: async () => ({ kind: 'valid' }),
    keyCheckFetch: async () => new Response('{}', { status: 200 }),
    renewMcpOAuth: async (c) => {
      await sleep(renewMs);
      return { ...c, accessToken: 'renewed', expiresAt: Date.now() + 3_600_000 };
    },
  });
  service.setProviderKey('groq', 'gsk_fake_groq_key_for_tests_1234');
  const logger = { info: () => undefined, warn: () => undefined };
  serverAsks = createServerAsks({
    logger,
    link: {
      isLinkOnline: () => linkUp,
      send: (event) => {
        setTimeout(() => {
          if (linkUp) service.handleHostEvent(event, 'd1');
        }, netMs / 2);
      },
    },
  });
  broker = new CredentialBroker({ hostId: 'd1', asks: serverAsks, logger, timeoutMs: LIMIT });
});
afterEach(() => {
  broker.close();
  service.close();
  rmSync(dir, { recursive: true, force: true });
});

async function settle(asks: Promise<unknown>[]) {
  const results = await Promise.allSettled(asks);
  return {
    ok: results.filter((r) => r.status === 'fulfilled').length,
    unanswered: results.filter(
      (r) => r.status === 'rejected' && r.reason instanceof CredentialUnanswered,
    ).length,
  };
}

const fast = (n: number) =>
  Array.from({ length: n }, () => broker.get('providerKey', 'groq', { purpose: 'crowd' }));

describe('a crowd of credential asks against the real server', () => {
  it('answers 190 asks made together when the round trip is short', async () => {
    expect(await settle(fast(190))).toEqual({ ok: 190, unanswered: 0 });
  });

  it('answers a crowd whose waiting in the queue is longer than the limit, because the clock starts at the send', async () => {
    // 190 asks, 8 at a time, 60 ms each: the last leaves the queue at about 1.4 s, more than twice the limit.
    netMs = 60;
    expect(await settle(fast(190))).toEqual({ ok: 190, unanswered: 0 });
  });

  it('is not held up by one slow ask in the crowd: 7 places carry on', async () => {
    service.setMcpOAuth(URL_SLOW, {
      authorizationServerUrl: 'https://auth.example.com',
      clientId: 'c',
      accessToken: 'old',
      refreshToken: 'r',
      expiresAt: Date.now() + 1000,
    });
    renewMs = LIMIT * 0.8;
    const slow = broker.get(
      'mcp',
      (await import('../src/shared-settings/held.js')).urlDigest(URL_SLOW),
      {
        purpose: 'crowd',
      },
    );
    expect(await settle([slow, ...fast(100)])).toEqual({ ok: 101, unanswered: 0 });
  });

  it('answers every ask once the link is back, when the answers were lost with it', async () => {
    const asks = fast(30);
    await sleep(3);
    // The link drops with answers on their way, and comes back.
    linkUp = false;
    serverAsks.gone({ at: Date.now(), cause: 'unexplained', code: 1006 });
    await sleep(netMs * 2);
    linkUp = true;
    broker.connected();
    expect(await settle(asks)).toEqual({ ok: 30, unanswered: 0 });
  });
});
