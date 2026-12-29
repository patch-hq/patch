// A screen or TV is the device that holds its key, not whoever holds its token
// (spec/10 § Proof of the device key).

import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as ed from '@noble/ed25519';
import WebSocket from 'ws';
import { mintSurfaceCredential, verifySurfaceCredential } from '@patch/auth';
import {
  connectionProofMessage,
  DEVICE_PROOF_HEADER,
  deviceKeyProofMessage,
  NEEDS_PROOF_ERROR,
  renewalProofMessage,
  requestProofMessage,
} from '@patch/wire';
import { WireTestClient, type WireTestClientOptions } from '@patch/wire/test-client';
import { callerRig } from './helpers/caller-rig.js';

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const key = (seed: number) => {
  const secret = new Uint8Array(32).fill(seed);
  return {
    publicKey: b64(ed.getPublicKey(secret)),
    sign: (message: string) => b64(ed.sign(new TextEncoder().encode(message), secret)),
  };
};
type Key = ReturnType<typeof key>;
const tablet = key(7);
const thief = key(8);
const nowSec = () => Math.floor(Date.now() / 1000);
const requestProof = (by: Key, token: string, at = nowSec()) =>
  `${at}.${by.sign(requestProofMessage(token, at))}`;

describe('the token of a screen or TV', () => {
  let rig: Awaited<ReturnType<typeof callerRig>>;
  let base: string;
  const sockets: Array<{ close(): unknown }> = [];
  beforeEach(async () => {
    rig = await callerRig();
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
    base = `ws://127.0.0.1:${(rig.app.server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    for (const s of sockets.splice(0)) await s.close();
    await rig.close();
  });

  /** One set up in Settings, an hour ago unless told, with the token it was shown. */
  const setUp = async (
    surfaceKind: 'screen' | 'tv' | 'voice-device',
    now = nowSec() - 3600,
  ): Promise<string> => {
    const surfaceId = `srf-${surfaceKind}`;
    rig.registry.upsertSurface({ surfaceId, surfaceKind, label: 'Kitchen', issuedAt: 1 });
    return mintSurfaceCredential({
      userPrivateKey: rig.user.privateKey,
      surfaceId,
      surfaceKind,
      label: 'Kitchen',
      now,
    });
  };
  const bind = (token: string, by: Key, proof?: string) => {
    const at = nowSec();
    return rig.app.inject({
      method: 'POST',
      url: '/api/auth/device-key',
      headers: {
        authorization: `Bearer ${token}`,
        ...(proof === undefined ? {} : { [DEVICE_PROOF_HEADER]: proof }),
      },
      payload: {
        publicKey: by.publicKey,
        at,
        signature: by.sign(deviceKeyProofMessage(token, by.publicKey, at)),
      },
    });
  };
  /** Binds and proves the key, as the display page does; the answer is the token it uses from then on. */
  const bound = async (token: string): Promise<string> => {
    const res = await bind(token, tablet, requestProof(tablet, token));
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { credential: string }).credential;
  };
  const timers = (token: string, proof?: string) =>
    rig.app.inject({
      method: 'POST',
      url: '/api/timers',
      headers: {
        authorization: `Bearer ${token}`,
        ...(proof === undefined ? {} : { [DEVICE_PROOF_HEADER]: proof }),
      },
      payload: { action: 'set', seconds: 600 },
    });
  /** Dials the control socket as a page does: 'in' once it is told its timers, else why it was closed and what it was told. */
  const dial = (token: string, proof?: string) =>
    new Promise<string>((resolve) => {
      const ws = new WebSocket(`${base}/device/control`, [
        'patch.device',
        token,
        ...(proof === undefined ? [] : [proof]),
      ]);
      sockets.push(ws);
      const { surface_id: deviceId } = JSON.parse(
        Buffer.from(token.split('.')[1]!, 'base64url').toString(),
      ) as { surface_id: string };
      ws.on('open', () =>
        ws.send(JSON.stringify({ type: 'hello', deviceId, fwVersion: '1', muted: false })),
      );
      ws.on('message', (d: Buffer) => {
        if ((JSON.parse(d.toString()) as { type: string }).type === 'timers') resolve('in');
      });
      ws.on('close', (code, reason: Buffer) => resolve(`${code} ${reason.toString()}`));
    });
  /** Dials the account socket: 'in', or the code and reason it was closed with. */
  const connect = async (auth: string, opts: Partial<WireTestClientOptions> = {}) => {
    const client = new WireTestClient({
      url: `${base}/ws`,
      auth,
      clientType: 'surface-web',
      ...opts,
    });
    sockets.push(client);
    const closed = new Promise<string>((resolve) => {
      client.onClose((code, reason) => resolve(`${code} ${reason}`));
    });
    const greeted = client.waitFor('auth.ok').then(
      () => 'in',
      () => closed,
    );
    await client.connect();
    return Promise.race([greeted, closed]);
  };

  it('cannot be made another device’s by a copy, long after it was set up', async () => {
    const old = await setUp('tv', nowSec() - 2 * 86_400);
    expect((await bind(old, thief, requestProof(thief, old))).statusCode).toBe(403);
    expect(await dial(old, requestProof(tablet, old))).toBe('in');
  });

  it.each(['screen', 'tv'] as const)(
    'set up on a %s works until its device shows a key, and a copy of it never again',
    async (kind) => {
      const old = await setUp(kind);
      expect(await dial(old)).toBe('in');
      expect((await timers(old)).statusCode).toBe(200);
      const open = sockets.at(-1) as WebSocket;
      const ended = new Promise((resolve) => open.on('close', (_code, why) => resolve(`${why}`)));
      const fresh = await bound(old);
      // Whoever opened a connection before the key was shown is asked for it, and not told it was removed.
      expect(await ended).toBe('auth error');

      for (const token of [old, fresh]) {
        for (const proof of [undefined, requestProof(thief, token)]) {
          expect(await dial(token, proof)).toBe('4401 auth error');
          const answer = await timers(token, proof);
          expect(answer.statusCode).toBe(403);
          expect(answer.json()).toMatchObject({ error: NEEDS_PROOF_ERROR });
        }
        expect(await dial(token, requestProof(tablet, token))).toBe('in');
        expect((await timers(token, requestProof(tablet, token))).statusCode).toBe(200);
        // Nor does it put a key of the copy's holder in place of the device's.
        expect((await bind(token, thief)).statusCode).toBe(403);
      }
    },
  );

  it('runs out once it is bound, and is renewed by the key alone', async () => {
    const fresh = await bound(await setUp('tv'));
    const claims = await verifySurfaceCredential(fresh, { userPublicKey: rig.user.publicKey });
    expect(claims.exp).toBe(claims.iat + 90 * 86_400);
    const ranOut = await mintSurfaceCredential({
      userPrivateKey: rig.user.privateKey,
      surfaceId: 'srf-tv',
      surfaceKind: 'tv',
      label: 'Kitchen',
      surfacePubkey: tablet.publicKey,
      expiresAt: nowSec() - 10,
    });
    expect(await dial(ranOut, requestProof(tablet, ranOut))).toBe('4401 credential expired');
  });

  it('opens the account socket only for the screen that answers with its key', async () => {
    const old = await setUp('screen');
    expect(await connect(old)).toBe('in');
    const fresh = await bound(old);
    const proves = (by: Key) => ({
      prove: (challenge: string) => by.sign(connectionProofMessage(fresh, challenge)),
    });
    expect(await connect(fresh, proves(tablet))).toBe('in');
    expect(await connect(fresh, proves(thief))).toBe('4401 auth error');
    expect(await connect(fresh)).toBe('4401 auth error');
    // The page an older server served: it reloads as too old, and keeps its token.
    expect(await connect(old, { protocol: 30 })).toBe('4426 client too old, update');
  });

  it('of a screen whose clock is wrong goes on working, since it could never sign the time', async () => {
    const old = await setUp('screen');
    expect((await bind(old, tablet)).statusCode).toBe(200);
    expect(await connect(old, { prove: (c) => tablet.sign(connectionProofMessage(old, c)) })).toBe(
      'in',
    );
    expect(await dial(old, requestProof(tablet, old, 1000))).toBe('in');
  });

  it('of a voice device, which has no key, works as it did', async () => {
    const token = await setUp('voice-device');
    expect(await dial(token)).toBe('in');
    expect((await bind(token, thief)).statusCode).toBe(403);
  });

  it('ends with the device: its open sockets close and nothing it holds works', async () => {
    const fresh = await bound(await setUp('screen'));
    const proof = requestProof(tablet, fresh);
    expect(await dial(fresh, proof)).toBe('in');
    const open = sockets.at(-1) as WebSocket;
    const closed = new Promise((resolve) => open.on('close', resolve));
    const web = await rig.surface('web');
    const removed = await rig.app.inject({
      method: 'POST',
      url: '/api/auth/revoke',
      headers: web,
      payload: { id: 'srf-screen', kind: 'surface' },
    });
    expect(removed.statusCode).toBe(200);
    expect(await closed).toBe(4401);
    expect(await dial(fresh, proof)).toBe('4401 unauthorised');
    expect((await timers(fresh, proof)).statusCode).toBe(401);
    const at = nowSec();
    const renewed = await rig.app.inject({
      method: 'POST',
      url: '/api/auth/renew',
      payload: { credential: fresh, at, signature: tablet.sign(renewalProofMessage(fresh, at)) },
    });
    expect(renewed.statusCode).toBe(403);
  });
});
