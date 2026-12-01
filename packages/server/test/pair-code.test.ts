// Short pairing codes (spec/10 § Surface linking): a linked device shows six
// characters, a new device types them. The slot half goes to the relay; the
// secret half is checked here, with a few tries per code.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { parseShortCode } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from '../src/host-link.js';
import { MAX_WRONG, ShortCodeStore } from '../src/short-codes.js';
import type { RelayService } from '../src/relay-service.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-pair-code-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const user = generateUserKeypair(() => new Uint8Array(32).fill(41));
const device = generateUserKeypair(() => new Uint8Array(32).fill(42));

async function setup(opts: { claim?: (slot: string, expiresAt: number) => Promise<void> } = {}) {
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({ surfaceId: 'srf-web', surfaceKind: 'web', label: 'mac', issuedAt: 1 });
  const claimed: { slot: string; expiresAt: number }[] = [];
  const relay = {
    info: () => ({ url: 'wss://relay.test', channel: 'c'.repeat(22), serverKey: 'k' }),
    claimSlot:
      opts.claim ??
      ((slot: string, expiresAt: number) => {
        claimed.push({ slot, expiresAt });
        return Promise.resolve();
      }),
  } as unknown as RelayService;
  const { app } = await buildAll({
    logger: false,
    registry,
    hostLink: new InProcessHostLink(),
    relay,
  });
  const bearer = await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 'srf-web',
    surfaceKind: 'web',
    label: 'mac',
  });
  const start = async (body: unknown = { short: true }) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/pair/start',
      headers: { authorization: `Bearer ${bearer}` },
      payload: body as object,
    });
  const redeem = (code: string, extra: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/pair/code',
      payload: {
        code,
        devicePublicKey: device.publicKey,
        clientType: 'surface-desktop',
        deviceId: 'dev-9',
        label: 'Studio',
        ...extra,
      },
    });
  return { app, claimed, start, redeem, registry };
}

describe('POST /api/auth/pair/start with a short code', () => {
  it('returns six characters and holds their slot at the relay, and only the slot', async () => {
    const { app, claimed, start } = await setup();
    try {
      const res = await start();
      expect(res.statusCode).toBe(200);
      const body = res.json() as { code: string; nonce: string; expiresAt: number };
      const parsed = parseShortCode(body.code);
      expect(claimed).toEqual([{ slot: parsed.slot, expiresAt: body.expiresAt }]);
      // Neither the secret half nor the nonce went to the relay.
      expect(JSON.stringify(claimed)).not.toContain(parsed.secret);
      expect(JSON.stringify(claimed)).not.toContain(body.nonce);
    } finally {
      await app.close();
    }
  });

  it('gives no code unless one is asked for', async () => {
    const { app, start } = await setup();
    try {
      const res = await start({});
      expect((res.json() as { code?: string }).code).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('says so, and gives no code, when the relay will not hold the slot', async () => {
    const { app, start } = await setup({ claim: () => Promise.reject(new Error('relay down')) });
    try {
      const res = await start();
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: string }).error).toContain('relay down');
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/auth/pair/code', () => {
  it('pairs a device that types the code, once', async () => {
    const { app, start, redeem, registry } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const res = await redeem(code.toLowerCase().replace('–', ' '));
      expect(res.statusCode).toBe(200);
      const body = res.json() as { credential: string; surfaceId: string };
      expect(registry.getSurface(body.surfaceId)?.surfaceKind).toBe('desktop');
      // Single use.
      const again = await redeem(code);
      expect(again.statusCode).toBe(410);
      expect((again.json() as { error: string }).error).toContain('expired or been used');
    } finally {
      await app.close();
    }
  });

  it('tells a wrong code in words, and burns the code after five wrong tries', async () => {
    const { app, start, redeem } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const { slot, secret } = parseShortCode(code);
      const wrong = slot + (secret === 'AAA' ? 'BBB' : 'AAA');
      for (let i = 0; i < MAX_WRONG - 1; i++) {
        const res = await redeem(wrong);
        expect(res.statusCode).toBe(400);
        expect((res.json() as { error: string }).error).toContain('not right');
      }
      expect((await redeem(wrong)).statusCode).toBe(410);
      // The real code no longer works either: the person makes another.
      expect((await redeem(code)).statusCode).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('refuses a code nobody holds, and a malformed one, in words', async () => {
    const { app, redeem } = await setup();
    try {
      expect((await redeem('ZZZ-ZZZ')).statusCode).toBe(410);
      const bad = await redeem('12');
      expect(bad.statusCode).toBe(400);
      expect((bad.json() as { error: string }).error).toContain('six characters');
    } finally {
      await app.close();
    }
  });

  it('does not use up the code when the device key is bad', async () => {
    const { app, start, redeem } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      expect((await redeem(code, { devicePublicKey: 'nope' })).statusCode).toBe(400);
      expect((await redeem(code)).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('ShortCodeStore', () => {
  it('forgets a code when its nonce expires, and never hands out a live slot twice', () => {
    const store = new ShortCodeStore();
    const slots = new Set<string>();
    for (let i = 0; i < 200; i++) slots.add(store.issue(`n${i}`, 1000, 0).slot);
    expect(slots.size).toBe(200);
    const one = store.issue('x', 1000, 0);
    expect(store.redeem(one, 1000)).toEqual({ ok: false, reason: 'gone' });
  });
});
