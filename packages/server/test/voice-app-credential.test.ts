// A `voice-app` credential (Patch Voice, spec/07 § Voice-only app) is held to
// calls by the server: default deny on HTTP and on the socket, and a phone's
// credential is not affected.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createPrivateKey, sign } from 'node:crypto';
import { generateUserKeypair, mintSurfaceCredential, verifySurfaceCredential } from '@patch/auth';
import { renewalProofMessage, VOICE_APP_FORBIDDEN } from '@patch/wire';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(61));
const device = generateUserKeypair(() => new Uint8Array(32).fill(62));
const deviceKey = createPrivateKey({
  key: { kty: 'OKP', crv: 'Ed25519', d: device.privateKey, x: device.publicKey },
  format: 'jwk',
});

describe('voice-app credential', () => {
  let dir: string;
  let registry: Registry;
  let built: BuiltApp;
  let voice: string;
  let phone: string;
  let listening: AddressInfo | null = null;

  const mint = (
    surfaceId: string,
    surfaceKind: 'voice-app' | 'mobile',
    extra: { now?: number; expiresAt?: number } = {},
  ): Promise<string> =>
    mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId,
      surfaceKind,
      label: surfaceId,
      surfacePubkey: device.publicKey,
      ...extra,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-app-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    registry.upsertSurface({
      surfaceId: 'voice-1',
      surfaceKind: 'voice-app',
      label: 'Patch Voice',
      issuedAt: 1,
    });
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'p',
      issuedAt: 1,
    });
    built = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
      internalToken: 'voice-app-test-secret-0123456789',
    });
    listening = null;
    voice = await mint('voice-1', 'voice-app');
    phone = await mint('phone-1', 'mobile');
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (
    token: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ) =>
    built.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });

  describe('HTTP', () => {
    it('signs in, reads the index and settings', async () => {
      const me = await call(voice, 'GET', '/api/auth/me');
      expect(me.statusCode).toBe(200);
      expect((me.json() as { surface: { surfaceKind: string } }).surface.surfaceKind).toBe(
        'voice-app',
      );
      expect((await call(voice, 'GET', '/api/chats?snoozed=include')).statusCode).toBe(200);
      expect((await call(voice, 'GET', '/api/settings/shared')).statusCode).toBe(200);
      expect((await call(voice, 'GET', '/api/settings')).statusCode).toBe(200);
    });

    it('gets past the guard to the call routes', async () => {
      const token = await call(voice, 'POST', '/api/voice/token', {
        chatId: 'nope',
        role: 'agent',
        surfaceKind: 'mobile',
      });
      expect(token.statusCode).not.toBe(403);
      expect(token.statusCode).not.toBe(401);
      const turn = await call(voice, 'POST', '/api/voice/direct/turn', {
        chatId: 'nope',
        text: 'hello',
      });
      // Reached the handler: the chat does not exist.
      expect(turn.statusCode).toBe(404);
    });

    it('signs itself out and nobody else', async () => {
      const other = await call(voice, 'POST', '/api/auth/revoke', { id: 'phone-1' });
      expect(other.statusCode).toBe(403);
      expect(registry.isSurfaceRevoked('phone-1')).toBe(false);
      const own = await call(voice, 'POST', '/api/auth/revoke', { id: 'voice-1' });
      expect(own.statusCode).toBe(200);
      expect(registry.isSurfaceRevoked('voice-1')).toBe(true);
    });

    it('is refused everything it is not given, in the same words', async () => {
      const refused: [Parameters<typeof call>[1], string, object?][] = [
        ['POST', '/api/chats/c1/send-to', { message: 'hi' }],
        ['POST', '/api/chats', { folder: '/tmp', message: 'x' }],
        ['POST', '/api/chats/c1/stop'],
        ['PATCH', '/api/settings/shared', { voiceAppAddress: 'https://x.example.com' }],
        ['PATCH', '/api/settings', {}],
        ['POST', '/api/auth/pair/start'],
        ['PUT', '/api/providers/keys/anthropic', { key: 'k' }],
        ['GET', '/api/jobs'],
        ['GET', '/api/hosts/h1/files'],
        ['POST', '/api/timers', {}],
        ['GET', '/api/chats/c1/history'],
        ['POST', '/api/voice/note'],
      ];
      for (const [method, url, payload] of refused) {
        const res = await call(voice, method, url, payload);
        expect(res.statusCode, `${method} ${url}`).toBe(403);
        expect(res.json()).toEqual(VOICE_APP_FORBIDDEN);
      }
    });

    it('is nobody once its credential has expired, and is told to renew', async () => {
      const now = Math.floor(Date.now() / 1000);
      const old = await mint('voice-1', 'voice-app', { now: now - 1000, expiresAt: now - 60 });
      const res = await call(old, 'POST', '/api/auth/pair/start');
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'credential expired' });
    });

    it("leaves a phone's credential alone", async () => {
      expect((await call(phone, 'POST', '/api/auth/pair/start')).statusCode).toBe(200);
      expect((await call(phone, 'GET', '/api/jobs')).statusCode).not.toBe(403);
      const patch = await call(phone, 'PATCH', '/api/settings/shared', {
        voiceAppAddress: 'https://voice.example.com',
      });
      expect(patch.statusCode).toBe(200);
    });

    it('a credential whose payload claims voice-app but does not verify is not treated as one', async () => {
      const forged = `${phone.split('.')[0]}.${Buffer.from(
        JSON.stringify({ surface_kind: 'voice-app' }),
      ).toString('base64url')}.${phone.split('.')[2]}`;
      const res = await call(forged, 'GET', '/api/jobs');
      // Refused by the route's own auth, not by the voice-only guard.
      expect(res.statusCode).toBe(401);
    });
  });

  describe('pairing and renewal', () => {
    it('pair/complete with surface-voice-app yields kind voice-app, and renewal keeps it', async () => {
      const start = await call(phone, 'POST', '/api/auth/pair/start');
      const { nonce } = start.json() as { nonce: string };
      const complete = await built.app.inject({
        method: 'POST',
        url: '/api/auth/pair/complete',
        payload: {
          nonce,
          devicePublicKey: device.publicKey,
          clientType: 'surface-voice-app',
          deviceId: 'voice:android-1',
        },
      });
      expect(complete.statusCode).toBe(200);
      const body = complete.json() as { credential: string; surfaceId: string };
      expect(registry.getSurface(body.surfaceId)?.surfaceKind).toBe('voice-app');
      const claims = await verifySurfaceCredential(body.credential, {
        userPublicKey: account.publicKey,
      });
      expect(claims.surface_kind).toBe('voice-app');
      expect(claims.exp).toBeDefined();

      const at = Math.floor(Date.now() / 1000);
      const signature = sign(
        null,
        Buffer.from(renewalProofMessage(body.credential, at)),
        deviceKey,
      ).toString('base64url');
      const renewed = await built.app.inject({
        method: 'POST',
        url: '/api/auth/renew',
        payload: { credential: body.credential, at, signature },
      });
      expect(renewed.statusCode).toBe(200);
      const fresh = await verifySurfaceCredential(
        (renewed.json() as { credential: string }).credential,
        { userPublicKey: account.publicKey },
      );
      expect(fresh.surface_kind).toBe('voice-app');
    });

    it('a code opened for Patch Voice cannot be redeemed as a full surface', async () => {
      const start = await call(phone, 'POST', '/api/auth/pair/start', {
        clientType: 'surface-voice-app',
      });
      expect(start.statusCode).toBe(200);
      const { nonce } = start.json() as { nonce: string };
      const redeemAs = (clientType: string) =>
        built.app.inject({
          method: 'POST',
          url: '/api/auth/pair/complete',
          payload: {
            nonce,
            devicePublicKey: device.publicKey,
            clientType,
            deviceId: 'voice:android-2',
          },
        });
      const before = registry.listSurfaces().length;
      for (const clientType of [
        'surface-mobile',
        'surface-web',
        'surface-desktop',
        'surface-terminal',
        'surface-cli',
        'surface-voice-device',
      ]) {
        const refused = await redeemAs(clientType);
        expect(refused.statusCode, clientType).toBe(400);
        expect(refused.json()).toEqual({
          error: 'This pairing code is for another kind of device',
        });
      }
      expect(registry.listSurfaces()).toHaveLength(before);
      // The refusals did not spend the code: the app it was made for still pairs.
      const paired = await redeemAs('surface-voice-app');
      expect(paired.statusCode).toBe(200);
      const { surfaceId } = paired.json() as { surfaceId: string };
      expect(registry.getSurface(surfaceId)?.surfaceKind).toBe('voice-app');
    });

    it('binds its device key with its own bearer', async () => {
      const res = await call(voice, 'POST', '/api/auth/device-key', {});
      // Past the guard: the body is what is wrong.
      expect(res.statusCode).not.toBe(403);
    });

    it('cannot start a pairing for another device', async () => {
      expect((await call(voice, 'POST', '/api/auth/pair/start', {})).statusCode).toBe(403);
    });
  });

  describe('socket', () => {
    // Patch Voice says `surface-mobile` in its hello: the wire's client types are a closed list, and the
    // server takes the surface's kind from its credential.
    async function connect(token: string, clientType: 'surface-mobile') {
      const addr = (await listen()).port;
      const client = new WireTestClient({
        url: `ws://127.0.0.1:${addr}/ws`,
        auth: token,
        clientType,
        deviceId: `dev-${clientType}`,
        deviceName: 'Pixel',
      });
      const ok = client.waitFor('auth.ok');
      await client.connect();
      await ok;
      return client;
    }
    async function listen(): Promise<AddressInfo> {
      if (!listening) {
        await built.app.listen({ port: 0, host: '127.0.0.1' });
        listening = built.app.server.address() as AddressInfo;
      }
      return listening;
    }

    it('takes call and follow frames, and refuses typed input and history, leaving the socket open', async () => {
      const client = await connect(voice, 'surface-mobile');
      try {
        const errors: { code: string; message: string }[] = [];
        client.on('chat.error', (e) => {
          errors.push(e.error as { code: string; message: string });
        });

        client.send({ type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'l1' });
        client.send({ type: 'chat.history_request', requestId: 'r1', chatId: 'c1' });
        const ack = client.waitFor('call.ack');
        client.send({ type: 'call.command', requestId: 'q1', op: 'end', callId: 'x' });
        await ack;
        client.send({ type: 'feed.follow', follow: [] });
        // A frame sent after the refusals is still handled: the socket is open.
        const ack2 = client.waitFor('call.ack', (e) => e.requestId === 'q2');
        client.send({ type: 'call.command', requestId: 'q2', op: 'end', callId: 'x' });
        await ack2;

        expect(errors.map((e) => e.code)).toEqual(['forbidden', 'forbidden']);
        expect(errors[0]!.message).toBe(VOICE_APP_FORBIDDEN.message);
      } finally {
        await client.close();
      }
    });

    it("does not refuse a phone's frames", async () => {
      const client = await connect(phone, 'surface-mobile');
      try {
        const errors: string[] = [];
        client.on('chat.error', (e) => errors.push(e.error.code));
        client.send({ type: 'chat.history_request', requestId: 'r1', chatId: 'c1' });
        const ack = client.waitFor('call.ack');
        client.send({ type: 'call.command', requestId: 'q1', op: 'end', callId: 'x' });
        await ack;
        expect(errors).not.toContain('forbidden');
      } finally {
        await client.close();
      }
    });
  });
});

describe('voiceAppAddress setting', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-addr-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('takes https, empty and loopback http, and refuses anything else', async () => {
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    registry.upsertSurface({ surfaceId: 'w1', surfaceKind: 'web', label: 'w', issuedAt: 1 });
    const built = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    try {
      const token = await mintSurfaceCredential({
        userPrivateKey: account.privateKey,
        surfaceId: 'w1',
        surfaceKind: 'web',
        label: 'w',
      });
      const patch = (voiceAppAddress: string) =>
        built.app.inject({
          method: 'PATCH',
          url: '/api/settings/shared',
          headers: { authorization: `Bearer ${token}` },
          payload: { voiceAppAddress },
        });
      expect((await patch('https://voice.example.com')).statusCode).toBe(200);
      const read = await built.app.inject({
        method: 'GET',
        url: '/api/settings/shared',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(
        (read.json() as { settings: { voiceAppAddress: string } }).settings?.voiceAppAddress ??
          (read.json() as { voiceAppAddress: string }).voiceAppAddress,
      ).toBe('https://voice.example.com');
      expect((await patch('')).statusCode).toBe(200);
      expect((await patch('http://127.0.0.1:3970')).statusCode).toBe(200);
      expect((await patch('http://voice.example.com')).statusCode).toBe(400);
      expect((await patch('not a url')).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });
});
