// Voice token mint + verify tests (group 13).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import {
  generateUserKeypair,
  mintSurfaceCredential,
  mintVoiceToken,
  verifyVoiceToken,
} from '@patch/auth';
import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { registerVoiceTokenRoute, type MintVoice } from '../src/voice/token.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(13));

const signer =
  (privateKey: string): MintVoice =>
  (args) =>
    mintVoiceToken({ ...args, privateKey });

/** A roster that holds the chats named, each on host d1. */
const knownChats = (...ids: string[]) =>
  ({
    get: async (chatId: string) =>
      ids.includes(chatId) ? { chatId, hostId: 'd1', folder: `/tmp/${chatId}` } : undefined,
  }) as never;

describe('POST /api/voice/token', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function makeApp(opts: { nowMs?: () => number } = {}) {
    const user = ACCOUNT;
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-web-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({
      logger: false,
      registry,
      hostLink,
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });
    // Seed a real chat into the roster so the mint route
    // (E1-d1) sees 'c1' as an existing chat. Without this, every mint 404s.
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/c1' });
    const credential = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web-1',
      surfaceKind: 'web',
      label: 'browser',
    });
    return { built, credential, hostLink, registry };
  }

  it('mints a token for an authenticated surface', async () => {
    const { built, credential } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        token: string;
        sessionId: string;
        expiresAt: number;
        audioUrl: string;
      };
      expect(body.audioUrl).toBe(`/audio/${body.sessionId}`);
      const claims = await verifyVoiceToken({ publicKey: ACCOUNT.publicKey, token: body.token });
      expect(claims.surfaceId).toBe('srf-web-1');
      expect(claims.sessionId).toBe(body.sessionId);
      // E1-d2: the minted token binds to the requested chatId.
      expect(claims.chatId).toBe('c1');
    } finally {
      await built.app.close();
    }
  });

  describe('per-session voice agent override', () => {
    const agent = {
      ...DEFAULT_VOICE_AGENT,
      provider: 'local' as const,
    };
    const mintWith = async (label: string) => {
      const { built, registry } = await makeApp();
      const user = ACCOUNT;
      registry.upsertSurface({
        surfaceId: 'srf-t',
        surfaceKind: 'web',
        label,
        issuedAt: 1,
      });
      const credential = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-t',
        surfaceKind: 'web',
        label,
      });
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web', agent },
      });
      await built.app.close();
      return res;
    };

    it('is signed into the token for a credential labelled for testing', async () => {
      const res = await mintWith('test-voice-bench');
      expect(res.statusCode).toBe(200);
      const claims = await verifyVoiceToken({
        publicKey: ACCOUNT.publicKey,
        token: (res.json() as { token: string }).token,
      });
      expect(claims.agent?.provider).toBe('local');
    });

    it('is refused for any other credential, and nothing is minted', async () => {
      const res = await mintWith('browser');
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: string }).error).toBe('agent_override_needs_test_credential');
    });
  });

  it('rejects a mint for an unknown chatId with 404 chat_not_found (E1-d1)', async () => {
    const { built, credential } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: {
          chatId: 'DOES_NOT_EXIST_AT_ALL_XYZ',
          role: 'voice-call',
          surfaceKind: 'web',
        },
      });
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: string }).error).toBe('chat_not_found');
    } finally {
      await built.app.close();
    }
  });

  // Todoist 6hmpWfjFjxmJqmvF: the New chat screen dictates before any chat exists.
  it('mints a voice-note token for draft:<hostId> when that host is online; refuses otherwise', async () => {
    const { built, credential } = await makeApp();
    try {
      const mint = (chatId: string, role: string) =>
        built.app.inject({
          method: 'POST',
          url: '/api/voice/token',
          headers: { authorization: `Bearer ${credential}` },
          payload: { chatId, role, surfaceKind: 'mobile' },
        });
      const away = await mint('draft:zz', 'voice-note');
      expect(away.statusCode).toBe(503);
      expect(away.json()).toMatchObject({ error: 'host_offline', hostId: 'zz' });
      expect((away.json() as { message: string }).message).toMatch(/is offline$/);
      const ok = await mint('draft:d1', 'voice-note');
      expect(ok.statusCode).toBe(200);
      const body = ok.json() as { token: string };
      expect(
        (await verifyVoiceToken({ publicKey: ACCOUNT.publicKey, token: body.token })).chatId,
      ).toBe('draft:d1');
      expect((await mint('draft:d1', 'voice-call')).statusCode).toBe(404);
      expect((await mint('new', 'voice-note')).statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });

  it('rejects missing bearer with 401', async () => {
    const { built } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('rejects bad payload with 400', async () => {
    const { built, credential } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'mystery', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it("mints a token for surfaceKind: 'device' (B-23 voice device)", async () => {
    const { built, credential } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'voice-device-conv', surfaceKind: 'device' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        token: string;
        sessionId: string;
        expiresAt: number;
        audioUrl: string;
      };
      const claims = await verifyVoiceToken({ publicKey: ACCOUNT.publicKey, token: body.token });
      expect(claims.surfaceId).toBe('srf-web-1');
      expect(claims.sessionId).toBe(body.sessionId);
    } finally {
      await built.app.close();
    }
  });

  it("accepts a voice device's own exp-less credential, which its host presents on its behalf", async () => {
    const { built } = await makeApp();
    try {
      const user = ACCOUNT;
      const deviceCredential = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-device-1',
        surfaceKind: 'voice-device',
        label: 'kitchen',
      });
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${deviceCredential}` },
        payload: { chatId: 'c1', role: 'voice-device-conv', surfaceKind: 'device' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { token: string };
      expect(
        (await verifyVoiceToken({ publicKey: ACCOUNT.publicKey, token: body.token })).surfaceId,
      ).toBe('srf-device-1');
    } finally {
      await built.app.close();
    }
  });

  it.each([
    ['screen', 21, true],
    ['screen', 20, undefined],
    ['web', 21, undefined],
  ] as const)(
    'tells a host who is speaking must be judged: %s surface, host protocol %i',
    async (kind, protocol, shared) => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(79));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const app = Fastify({ logger: false });
      registerVoiceTokenRoute(app, {
        logger: {
          warn: () => undefined,
          info: () => undefined,
        } as unknown as import('pino').Logger,
        registry,
        roster: knownChats('c1'),
        mintVoice: signer(user.privateKey),
        isHostOnline: () => true,
        hostProtocol: () => protocol,
        recordSessionHost: () => undefined,
        verifyCredential: async () => ({
          sub: user.publicKey,
          surface_id: 'srf-1',
          surface_kind: kind,
          label: 'Kitchen',
          iat: 1,
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
      });
      try {
        const res = await app.inject({
          method: 'POST',
          url: '/api/voice/token',
          headers: { authorization: 'Bearer stubbed' },
          payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
        });
        const { token } = res.json() as { token: string };
        expect((await verifyVoiceToken({ publicKey: user.publicKey, token })).shared).toBe(shared);
      } finally {
        await app.close();
      }
    },
  );

  it('still refuses an exp-less credential for any other surface kind', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(78));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const roster = knownChats('c1');
    const app = Fastify({ logger: false });
    registerVoiceTokenRoute(app, {
      logger: { warn: () => undefined, info: () => undefined } as unknown as import('pino').Logger,
      registry,
      roster,
      mintVoice: signer(user.privateKey),
      isHostOnline: () => true,
      hostProtocol: () => 21,
      recordSessionHost: () => undefined,
      // A web credential with no exp: mintSurfaceCredential always gives web
      // one, so the verifier's answer is stubbed.
      verifyCredential: async () => ({
        sub: user.publicKey,
        surface_id: 'srf-web-no-exp',
        surface_kind: 'web',
        label: 'browser',
        iat: 1,
      }),
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: 'Bearer stubbed' },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('rejects an invalid bearer with 401', async () => {
    const { built } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: 'Bearer not-a-jwt' },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('rejects with 401 "no account" when no account has been bootstrapped', async () => {
    const registry = Registry.load(dir); // no bootstrapAccount() call
    const hostLink = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: 'Bearer whatever' },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(401);
      expect((res.json() as { error: string }).error).toBe('no account');
    } finally {
      await built.app.close();
    }
  });

  it('rejects a revoked surface with 401 "surface revoked"', async () => {
    const { built, credential, registry } = await makeApp();
    registry.revoke('srf-web-1');
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(401);
      expect((res.json() as { error: string }).error).toBe('surface revoked');
    } finally {
      await built.app.close();
    }
  });

  it('mints a token whose expiry reflects the injected clock (nowMs)', async () => {
    // Pinned to the real "now" (not an arbitrary calendar date) so the
    // surface credential's own iat/exp window — validated against this same
    // clock — stays satisfied.
    const fixedNow = Date.now();
    const { built, credential } = await makeApp({ nowMs: () => fixedNow });
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { expiresAt: number };
      expect(body.expiresAt).toBe(fixedNow + 5 * 60_000);
    } finally {
      await built.app.close();
    }
  });

  it('registerVoiceTokenRoute returns 500 "registry missing isRevoked" for a partial registry stub', async () => {
    // A raw Fastify app + a hand-built registry stub, bypassing buildAll
    // (whose real Registry always has isRevoked) to exercise the defensive
    // type-narrowing guard directly.
    const app = Fastify({ logger: false });
    const stubRegistry = {
      getAccount: () => ({ accountId: 'acct-1', userPublicKey: 'pub', createdAt: 1 }),
      // isRevoked intentionally omitted.
    } as unknown as Registry;
    registerVoiceTokenRoute(app, {
      logger: { warn: () => undefined, info: () => undefined } as unknown as import('pino').Logger,
      registry: stubRegistry,
      roster: knownChats(),
      mintVoice: signer(ACCOUNT.privateKey),
      isHostOnline: () => true,
      hostProtocol: () => 21,
      recordSessionHost: () => undefined,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: 'Bearer anything' },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: string }).error).toBe('registry missing isRevoked');
    } finally {
      await app.close();
    }
  });

  it('honors sessionIdFactory / jtiFactory test hooks (registered directly, not via buildAll)', async () => {
    // buildAll doesn't wire these two test-only hooks through, so this drives
    // registerVoiceTokenRoute directly against a raw Fastify app + a real
    // Registry/roster, mirroring what buildAll assembles.
    const user = generateUserKeypair(() => new Uint8Array(32).fill(77));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-hooks',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const roster = knownChats('c1');
    const app = Fastify({ logger: false });
    registerVoiceTokenRoute(app, {
      logger: { warn: () => undefined, info: () => undefined } as unknown as import('pino').Logger,
      registry,
      roster,
      mintVoice: signer(user.privateKey),
      isHostOnline: () => true,
      hostProtocol: () => 21,
      recordSessionHost: () => undefined,
      sessionIdFactory: () => 'fixed-session-id',
      jtiFactory: () => 'fixed-jti',
    });
    const credential = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-hooks',
      surfaceKind: 'web',
      label: 'browser',
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/voice/token',
        headers: { authorization: `Bearer ${credential}` },
        payload: { chatId: 'c1', role: 'voice-call', surfaceKind: 'web' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { token: string; sessionId: string; audioUrl: string };
      expect(body.sessionId).toBe('fixed-session-id');
      expect(body.audioUrl).toBe('/audio/fixed-session-id');
      const claims = await verifyVoiceToken({ publicKey: user.publicKey, token: body.token });
      expect(claims.jti).toBe('fixed-jti');
      expect(claims.sessionId).toBe('fixed-session-id');
    } finally {
      await app.close();
    }
  });
});
