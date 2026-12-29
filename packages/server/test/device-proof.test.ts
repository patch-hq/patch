// A person's app is the one that holds the device key, not whoever holds its credential
// (spec/10 § Proof of the device key).

import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as ed from '@noble/ed25519';
import { mintSurfaceCredential } from '@patch/auth';
import {
  connectionProofMessage,
  DEVICE_PROOF_HEADER,
  NEEDS_PROOF_ERROR,
  requestProofMessage,
} from '@patch/wire';
import { WireTestClient, type WireTestClientOptions } from '@patch/wire/test-client';
import { SERVER_ENTRIES } from '../src/account-data.js';
import { PROVING_SURFACES_FILE, Registry } from '../src/registry.js';
import { sensitiveAnswers } from '../src/permissions/answers.js';
import { callerRig } from './helpers/caller-rig.js';

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const device = (seed: number) => {
  const secret = new Uint8Array(32).fill(seed);
  return {
    publicKey: b64(ed.getPublicKey(secret)),
    sign: (message: string) => b64(ed.sign(new TextEncoder().encode(message), secret)),
  };
};
const phone = device(7);
const thief = device(8);
const nowSec = () => Math.floor(Date.now() / 1000);

describe('a credential whose app proves its device key', () => {
  let rig: Awaited<ReturnType<typeof callerRig>>;
  let credential: string;
  let url: string;
  const clients: WireTestClient[] = [];
  beforeEach(async () => {
    rig = await callerRig();
    rig.registry.upsertSurface({
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'Phone',
      issuedAt: 1,
    });
    credential = await mintSurfaceCredential({
      userPrivateKey: rig.user.privateKey,
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'Phone',
      surfacePubkey: phone.publicKey,
    });
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
    url = `ws://127.0.0.1:${(rig.app.server.address() as AddressInfo).port}/ws`;
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    await rig.close();
  });

  const connect = async (opts: Partial<WireTestClientOptions> = {}) => {
    const client = new WireTestClient({
      url,
      auth: credential,
      clientType: 'surface-mobile',
      deviceId: 'the-phone',
      ...opts,
    });
    clients.push(client);
    const greeted = client.waitFor('auth.ok');
    await client.connect();
    await greeted;
    return client;
  };
  const proves = (key: ReturnType<typeof device>) => ({
    prove: (challenge: string) => key.sign(connectionProofMessage(credential, challenge)),
  });
  /** Opens a host's shell, which only a person's app may, and says whether it was refused. */
  const refused = async (client: WireTestClient): Promise<boolean> => {
    const answer = client.waitFor('chat.error');
    client.send({ type: 'patch.terminal.open', sessionId: 's1', hostId: 'no-such-host' } as never);
    return (await answer).error.code === 'forbidden';
  };
  const makeDevice = async (proof?: string) =>
    rig.app.inject({
      method: 'POST',
      url: '/api/devices',
      headers: {
        authorization: `Bearer ${credential}`,
        ...(proof === undefined ? {} : { [DEVICE_PROOF_HEADER]: proof }),
      },
      payload: { label: 'Kitchen', kind: 'screen' },
    });
  const requestProof = (key: ReturnType<typeof device>, at = nowSec()) =>
    `${at}.${key.sign(requestProofMessage(credential, at))}`;

  it('keeps every right of an app from before proof, until that app has given one', async () => {
    expect(await refused(await connect({ protocol: 30 }))).toBe(false);
    expect((await makeDevice()).statusCode).toBe(200);
    expect(await refused(await connect(proves(phone)))).toBe(false);
    expect((await makeDevice()).statusCode).toBe(403);
  });

  it('ends the connections opened before it, so that a copy’s is asked for the key', async () => {
    const copy = await connect({ protocol: 30 });
    const closed = new Promise((resolve) => copy.onClose((code) => resolve(code)));
    const own = await connect(proves(phone));
    expect(await closed).toBe(4401);
    // The one that proved it stays.
    expect(await refused(own)).toBe(false);
  });

  it.each([
    ['says nothing', {}],
    ['signs with a key of its own', proves(thief)],
    ['says it is too old to sign', { protocol: 30 }],
    [
      'signs another challenge',
      { prove: () => phone.sign(connectionProofMessage(credential, 'seen-before')) },
    ],
  ])('a copy of it that %s connects as a terminal does', async (_what, opts) => {
    await connect(proves(phone));
    const copy = { ...opts, deviceId: 'the-copy', deviceName: 'patch-cli' };
    expect(await refused(await connect(copy))).toBe(true);
    // Nor does it name the device it is a copy of.
    expect(rig.registry.getSurface('srf-phone')).toMatchObject({ deviceId: 'the-phone' });
    expect(rig.registry.getSurface('srf-phone')?.label).not.toBe('patch-cli');
    expect(await refused(await connect(proves(phone)))).toBe(false);
  });

  it('a REST call that needs a person takes a fresh proof by the same key, and nothing else', async () => {
    await connect(proves(phone));
    expect((await makeDevice(requestProof(phone))).statusCode).toBe(200);
    for (const proof of [
      undefined,
      'nonsense',
      requestProof(thief),
      requestProof(phone, nowSec() - 600),
      `${nowSec() + 1}.${requestProof(phone).split('.')[1]}`,
    ]) {
      const answer = await makeDevice(proof);
      expect(answer.statusCode, String(proof)).toBe(403);
      expect(answer.json()).toMatchObject({ error: NEEDS_PROOF_ERROR });
    }
    // What a terminal may read, a copy still may: it is the credential's until it is revoked.
    const chats = await rig.app.inject({
      url: '/api/chats',
      headers: { authorization: `Bearer ${credential}` },
    });
    expect(chats.statusCode).toBe(200);
  });

  it('a copy cannot put a key of its own in place of the one proved', async () => {
    await connect(proves(phone));
    expect(
      rig.registry.surfaceBindAllows(
        { surfaceId: 'srf-phone', issuedAt: nowSec() },
        thief.publicKey,
        nowSec(),
      ),
    ).toBe(false);
  });

  it('is held to it after the server restarts, and starts afresh when the device pairs again', async () => {
    await connect(proves(phone));
    expect(SERVER_ENTRIES).toContain(PROVING_SURFACES_FILE);
    const again = Registry.load(rig.dataDir);
    expect(again.mustProveKey('srf-phone')).toBe(true);
    again.pairSurface({
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'Phone',
      issuedAt: nowSec(),
    });
    expect(Registry.load(rig.dataDir).mustProveKey('srf-phone')).toBe(false);
  });

  it('is not written while the server is stopped to be copied: the copy would not match', () => {
    const file = join(rig.dataDir, PROVING_SURFACES_FILE);
    Registry.load(rig.dataDir).freeze().recordProvenKey('srf-phone', phone.publicKey);
    expect(existsSync(file)).toBe(false);
  });
});

it('a sensitive card is not answered from a connection that has not proved its key', () => {
  const answered: unknown[] = [];
  const app = { surfaceId: 'srf-phone' };
  const answers = sensitiveAnswers({
    approvals: {
      has: () => true,
      waiting: () => ({ uses: [], chatId: 'c1' }),
      answer: (...said: unknown[]) => answered.push(said),
    },
    allowances: {},
    personsApp: () => app,
    gate: { required: () => false },
    log: { info: () => {} },
  } as never);
  const deny = { type: 'chat.permission_response', requestId: 'r1', approve: false } as never;
  expect(answers(deny, { ...app, protocol: 31, unproved: true })).toMatchObject({
    refused: expect.any(String),
  });
  expect(answered).toEqual([]);
  expect(answers(deny, { ...app, protocol: 31 })).toBe('pass');
  expect(answered).toHaveLength(1);
});
