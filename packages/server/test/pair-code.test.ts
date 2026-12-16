// Short pairing codes (spec/10 § Surface linking): a linked device shows six
// characters, a new device types them. The slot half goes to the relay; the
// secret half is checked here, with a few tries per code.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { parseShortCode } from '@patch/wire';
import { lookupPairSlot } from '@patch/relay';
import { createRelayServer } from '@patch/relay/server';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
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

async function setup(
  opts: { claim?: (slot: string, expiresAt: number) => Promise<void>; relay?: boolean } = {},
) {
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
    // A public-address server has no relay channel: its slots go through `directSlots`.
    ...(opts.relay === false
      ? {
          directSlots: {
            claim:
              opts.claim ??
              ((slot: string, expiresAt: number) => {
                claimed.push({ slot, expiresAt });
                return Promise.resolve();
              }),
          },
        }
      : { relay }),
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

describe('a server with a public address and no relay channel', () => {
  const saved = process.env['PATCH_PUBLIC_URL'];
  afterEach(() => {
    if (saved === undefined) delete process.env['PATCH_PUBLIC_URL'];
    else process.env['PATCH_PUBLIC_URL'] = saved;
  });

  it('issues a code and holds its slot for the public address, and the typed code pairs', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example.test/';
    const { app, claimed, start, redeem, registry } = await setup({ relay: false });
    try {
      const res = await start();
      expect(res.statusCode).toBe(200);
      const body = res.json() as { code: string; nonce: string; expiresAt: number };
      const parsed = parseShortCode(body.code);
      expect(claimed).toEqual([{ slot: parsed.slot, expiresAt: body.expiresAt }]);
      expect(JSON.stringify(claimed)).not.toContain(parsed.secret);
      const paired = await redeem(body.code);
      expect(paired.statusCode).toBe(200);
      expect(
        registry.getSurface((paired.json() as { surfaceId: string }).surfaceId)?.surfaceKind,
      ).toBe('desktop');
      expect((await redeem(body.code)).statusCode).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('burns the code after five wrong tries, as for a relayed one', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example.test';
    const { app, start, redeem } = await setup({ relay: false });
    try {
      const { code } = (await start()).json() as { code: string };
      const { slot, secret } = parseShortCode(code);
      const wrong = slot + (secret === 'AAA' ? 'BBB' : 'AAA');
      for (let i = 0; i < MAX_WRONG - 1; i++) expect((await redeem(wrong)).statusCode).toBe(400);
      expect((await redeem(wrong)).statusCode).toBe(410);
      expect((await redeem(code)).statusCode).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('says so, and gives no code, when the directory will not hold the slot', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example.test';
    const { app, start } = await setup({
      relay: false,
      claim: () => Promise.reject(new Error('relay down')),
    });
    try {
      const res = await start();
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: string }).error).toContain('relay down');
    } finally {
      await app.close();
    }
  });

  it('with neither a public address nor a relay, says what to set', async () => {
    delete process.env['PATCH_PUBLIC_URL'];
    const savedServerUrl = process.env['PATCH_SERVER_URL'];
    delete process.env['PATCH_SERVER_URL'];
    const { app, start } = await setup({ relay: false });
    try {
      const res = await start();
      expect(res.statusCode).toBe(409);
      expect((res.json() as { error: string }).error).toContain('PATCH_PUBLIC_URL');
    } finally {
      if (savedServerUrl !== undefined) process.env['PATCH_SERVER_URL'] = savedServerUrl;
      await app.close();
    }
  });
});

describe('a public-address server end to end with a local relay directory', () => {
  it('claims its slot at the directory by address, and a device completes pairing over HTTP with the typed code', async () => {
    const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
    const relayUrl = `ws://127.0.0.1:${relay.port}`;
    const saved = {
      relay: process.env['PATCH_RELAY_URL'],
      pub: process.env['PATCH_PUBLIC_URL'],
    };
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'mac',
      issuedAt: 1,
    });
    process.env['PATCH_RELAY_URL'] = relayUrl;
    const { app } = await buildAll({
      logger: false,
      registry,
      dataDir: dir,
      hostLink: new InProcessHostLink(),
    });
    try {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const address = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
      process.env['PATCH_PUBLIC_URL'] = address;
      const bearer = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-web',
        surfaceKind: 'web',
        label: 'mac',
      });
      const started = await fetch(`${address}/api/auth/pair/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ short: true }),
      });
      expect(started.status).toBe(200);
      const { code } = (await started.json()) as { code: string };
      const { slot, secret } = parseShortCode(code);

      // What the directory holds: the address and a key, and no secret.
      const found = await lookupPairSlot(relayUrl, slot);
      expect(found.servers).toEqual([]);
      expect(found.direct).toHaveLength(1);
      expect(found.direct[0]?.server).toBe(address);
      expect(JSON.stringify(found)).not.toContain(secret);

      const redeem = (typed: string) =>
        fetch(`${found.direct[0]!.server}/api/auth/pair/code`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            code: typed,
            devicePublicKey: device.publicKey,
            clientType: 'surface-desktop',
            deviceId: 'dev-9',
            label: 'Studio',
          }),
        });
      const wrong = slot + (secret === 'AAA' ? 'BBB' : 'AAA');
      expect((await redeem(wrong)).status).toBe(400);
      const ok = await redeem(slot + secret);
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { credential?: string }).credential).toBeTruthy();
      expect((await redeem(slot + secret)).status).toBe(410);
    } finally {
      for (const [k, v] of [
        ['PATCH_RELAY_URL', saved.relay],
        ['PATCH_PUBLIC_URL', saved.pub],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await app.close();
      await relay.close();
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

  it('pairs Patch Voice as a voice-app surface', async () => {
    const { app, start, redeem, registry } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const res = await redeem(code, { clientType: 'surface-voice-app', deviceId: 'voice:dev-9' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { surfaceId: string };
      expect(registry.getSurface(body.surfaceId)?.surfaceKind).toBe('voice-app');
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
