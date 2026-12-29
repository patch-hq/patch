// Short pairing codes (spec/10 § Short pairing code): a linked device shows eight
// characters, a new device types them. The first three go to the relay; the
// code itself is never sent: the new device proves it has it with a key
// exchange, and every exchange started counts as a guess.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import {
  beginTypedCode,
  openTypedCode,
  proveTypedCode,
  sealTypedCode,
  type TypedCodeServer,
} from '@patch/auth/typed-code';
import { parseShortCode } from '@patch/wire';
import { lookupPairSlot } from '@patch/relay';
import { createRelayServer } from '@patch/relay/server';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import {
  PAIR_CODE_GUESSES as CODE_GUESSES,
  PAIR_CODE_GUESSES_PER_CALLER as MAX_GUESSES,
} from '../src/edge/limits.js';
import { PairSlotFullError } from '@patch/relay';
import { ShortCodeStore } from '../src/short-codes.js';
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

type Post = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>;

/**
 * What a new device does with a typed code. `status` 0 means the server did not
 * show it holds that code, so the device sent nothing more.
 */
async function typeCode(
  post: Post,
  at: TypedCodeServer,
  typed: string,
  extra: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, string> }> {
  const { slot, secret } = parseShortCode(typed);
  const code = `${slot}${secret}`;
  const begun = await beginTypedCode(code);
  const started = await post('/api/auth/pair/code/start', { slot, request: begun.request });
  const answer = started.body as Record<string, string>;
  if (started.status !== 200) return { status: started.status, body: answer };
  const proved = await proveTypedCode(begun.state, code, { slot, server: at }, answer['response']!);
  if (!proved) return { status: 0, body: {} };
  const finished = await post('/api/auth/pair/code/finish', {
    attempt: answer['attempt'],
    proof: proved.proof,
    sealed: sealTypedCode(proved.sessionKey, 'device', {
      devicePublicKey: device.publicKey,
      clientType: 'surface-desktop',
      deviceId: 'dev-9',
      label: 'Studio',
      ...extra,
    }),
  });
  const body = finished.body as Record<string, string>;
  return {
    status: finished.status,
    body:
      finished.status === 200
        ? (openTypedCode(proved.sessionKey, 'server', body['sealed']!) as Record<string, string>)
        : body,
  };
}

/** The code with its last character changed. */
const miss = (code: string): string => code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A');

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
  const postFrom =
    (remoteAddress: string): Post =>
    async (url, payload) => {
      const res = await app.inject({
        method: 'POST',
        url,
        remoteAddress,
        payload: payload as object,
      });
      return { status: res.statusCode, body: res.json() };
    };
  const post = postFrom('127.0.0.1');
  // What a device connects to: the relay's server key, or the public address.
  const at = (): TypedCodeServer =>
    opts.relay === false
      ? { server: process.env['PATCH_PUBLIC_URL']!.replace(/\/+$/, '') }
      : { serverKey: 'k' };
  const redeem = (code: string, extra: Record<string, unknown> = {}) =>
    typeCode(post, at(), code, extra);
  const redeemFrom = (address: string, code: string) => typeCode(postFrom(address), at(), code);
  return { app, claimed, start, redeem, redeemFrom, post, registry };
}

describe('POST /api/auth/pair/start with a short code', () => {
  it('returns eight characters and holds their slot at the relay, and only the slot', async () => {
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
      expect(paired.status).toBe(200);
      expect(registry.getSurface(paired.body['surfaceId']!)?.surfaceKind).toBe('desktop');
      expect((await redeem(body.code)).status).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('stops answering after five guesses, as for a relayed one', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example.test';
    const { app, start, redeem } = await setup({ relay: false });
    try {
      const { code } = (await start()).json() as { code: string };
      for (let i = 0; i < MAX_GUESSES; i++) expect((await redeem(miss(code))).status).toBe(0);
      expect((await redeem(miss(code))).status).toBe(410);
      expect((await redeem(code)).status).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('keeps the code for its owner when a stranger has used up their own guesses', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example.test';
    const { app, start, redeem, redeemFrom } = await setup({ relay: false });
    try {
      const { code } = (await start()).json() as { code: string };
      for (let i = 0; i < MAX_GUESSES; i++) await redeemFrom('203.0.113.9', miss(code));
      expect((await redeemFrom('203.0.113.9', code)).status).toBe(410);
      expect((await redeem(code)).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('answers only so many guesses of one code in all, however many callers make them', async () => {
    const store = new ShortCodeStore();
    const at = { serverKey: 'k' };
    const code = await store.issue('n', 60_000, at, 0);
    const { request } = await beginTypedCode(`${code.slot}${code.secret}`);
    for (let i = 0; i < CODE_GUESSES; i++) {
      expect(await store.start(code.slot, request, `caller-${i}`, 0)).not.toBeNull();
    }
    expect(await store.start(code.slot, request, 'one-more', 0)).toBeNull();
  });

  it('makes a code in another slot when the directory’s slot is full', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example.test';
    const asked: string[] = [];
    const { app, start } = await setup({
      relay: false,
      claim: (slot) => {
        asked.push(slot);
        return asked.length === 1 ? Promise.reject(new PairSlotFullError()) : Promise.resolve();
      },
    });
    try {
      const res = await start();
      expect(res.statusCode).toBe(200);
      expect(asked).toHaveLength(2);
      expect(parseShortCode((res.json() as { code: string }).code).slot).toBe(asked[1]);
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

      const post: Post = async (path, body) => {
        const res = await fetch(`${found.direct[0]!.server}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
      };
      const redeem = (typed: string) => typeCode(post, { server: address }, typed);
      expect((await redeem(miss(code))).status).toBe(0);
      const ok = await redeem(code);
      expect(ok.status).toBe(200);
      expect(ok.body['credential']).toBeTruthy();
      expect((await redeem(code)).status).toBe(410);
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

describe('POST /api/auth/pair/code/start and /finish', () => {
  it('pairs a device that types the code, once', async () => {
    const { app, start, redeem, registry } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const res = await redeem(code.toLowerCase().replace('–', ' '));
      expect(res.status).toBe(200);
      expect(registry.getSurface(res.body['surfaceId']!)?.surfaceKind).toBe('desktop');
      // Single use.
      const again = await redeem(code);
      expect(again.status).toBe(410);
      expect(again.body['error']).toContain('expired or been used');
    } finally {
      await app.close();
    }
  });

  it('pairs Patch Voice as a voice-app surface', async () => {
    const { app, start, redeem, registry } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const res = await redeem(code, { clientType: 'surface-voice-app', deviceId: 'voice:dev-9' });
      expect(res.status).toBe(200);
      expect(registry.getSurface(res.body['surfaceId']!)?.surfaceKind).toBe('voice-app');
    } finally {
      await app.close();
    }
  });

  it('a code opened without a kind pairs an app, and no terminal or voice device', async () => {
    const { app, start, redeem } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      for (const clientType of ['surface-cli', 'surface-voice-device']) {
        expect((await redeem(code, { clientType })).status, clientType).toBe(400);
      }
      expect((await redeem(code, { clientType: 'surface-mobile' })).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('holds a typed code opened for Patch Voice to that kind', async () => {
    const { app, start, redeem, registry } = await setup();
    try {
      const { code } = (await start({ short: true, clientType: 'surface-voice-app' })).json() as {
        code: string;
      };
      const refused = await redeem(code, { clientType: 'surface-mobile' });
      expect(refused.status).toBe(400);
      expect(refused.body['error']).toBe('This pairing code is for another kind of device');
      const res = await redeem(code, { clientType: 'surface-voice-app', deviceId: 'voice:dev-9' });
      expect(res.status).toBe(200);
      expect(registry.getSurface(res.body['surfaceId']!)?.surfaceKind).toBe('voice-app');
    } finally {
      await app.close();
    }
  });

  it('is never sent the code, in either request', async () => {
    const { app, start, post } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const { secret } = parseShortCode(code);
      const sent: string[] = [];
      const recording: Post = (path, body) => {
        sent.push(JSON.stringify(body));
        return post(path, body);
      };
      expect((await typeCode(recording, { serverKey: 'k' }, code)).status).toBe(200);
      expect(sent).toHaveLength(2);
      expect(sent.join()).not.toContain(secret);
      expect(sent.join()).not.toContain(device.publicKey);
    } finally {
      await app.close();
    }
  });

  it('cannot be passed on by another server: the device binds what it connected to', async () => {
    const { app, start, post } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      // The right code, typed at a device that connected to a server with another key,
      // which forwards everything here. The proof fails and nothing more is sent.
      expect((await typeCode(post, { serverKey: 'other' }, code)).status).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('gives nothing for a made-up proof, or one sent twice', async () => {
    const { app, start, post } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const { slot } = parseShortCode(code);
      const begun = await beginTypedCode('WRONGONE');
      const { attempt } = (
        await post('/api/auth/pair/code/start', { slot, request: begun.request })
      ).body as { attempt: string };
      const forged = { attempt, proof: 'AAAA', sealed: 'AAAA' };
      const refused = await post('/api/auth/pair/code/finish', forged);
      expect(refused.status).toBe(400);
      expect((refused.body as { error: string }).error).toContain('not right');
      expect((await post('/api/auth/pair/code/finish', forged)).status).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('refuses a device key that was altered on the way, and keeps the code', async () => {
    const { app, start, post, redeem } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      const altering: Post = (path, body) =>
        post(
          path,
          path.endsWith('finish')
            ? {
                ...(body as object),
                sealed: sealTypedCode(Buffer.alloc(64).toString('base64url'), 'device', {}),
              }
            : body,
        );
      const res = await typeCode(altering, { serverKey: 'k' }, code);
      expect(res.status).toBe(400);
      expect(res.body['error']).toContain('altered');
      expect((await redeem(code)).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses a slot nobody holds and a message that is not one', async () => {
    const { app, start, post } = await setup();
    try {
      const { request } = await beginTypedCode('ZZZZZZZZ');
      expect((await post('/api/auth/pair/code/start', { slot: 'ZZZ', request })).status).toBe(410);
      expect((await post('/api/auth/pair/code/start', { slot: '12', request })).status).toBe(400);
      const { slot } = parseShortCode(((await start()).json() as { code: string }).code);
      const bad = await post('/api/auth/pair/code/start', { slot, request: 'AAAA' });
      expect(bad.status).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('does not use up the code when the device key is bad', async () => {
    const { app, start, redeem } = await setup();
    try {
      const { code } = (await start()).json() as { code: string };
      expect((await redeem(code, { devicePublicKey: 'nope' })).status).toBe(400);
      expect((await redeem(code)).status).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('ShortCodeStore', () => {
  const at = { serverKey: 'k' };

  it('forgets a code when its nonce expires, and never hands out a live slot twice', async () => {
    const store = new ShortCodeStore();
    const codes = await Promise.all(
      Array.from({ length: 50 }, (_, i) => store.issue(`n${i}`, 1000, at, 0)),
    );
    expect(new Set(codes.map((c) => c.slot)).size).toBe(50);
    const { request } = await beginTypedCode('ZZZZZZZZ');
    expect(await store.start(codes[0]!.slot, request, 'a', 1000)).toBeNull();
  });

  it('answers no more than five starts, however many arrive at once', async () => {
    const store = new ShortCodeStore();
    const { slot } = await store.issue('n', 1000, at, 0);
    const { request } = await beginTypedCode('ZZZZZZZZ');
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => store.start(slot, request, 'a', 0)),
    );
    expect(answers.filter((a) => a !== null)).toHaveLength(MAX_GUESSES);
  });
});
