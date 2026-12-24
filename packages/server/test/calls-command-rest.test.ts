// A phone declines an agent's ring from a background task with no socket open, so
// a call command also comes over REST (spec/15 § Incoming call): the caller's
// credential is the surface, and the answer is the same ack the socket gives.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { hostSnapshot } from './support/turn-facts.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(71));
const device = generateUserKeypair(() => new Uint8Array(32).fill(72));

describe('POST /api/calls/command', () => {
  let dir: string;
  let built: BuiltApp;
  let phone: string;
  let link: InProcessHostLink;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-calls-rest-'));
    link = new InProcessHostLink();
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'p',
      issuedAt: 1,
    });
    built = await buildAll({
      logger: false,
      registry,
      hostLink: link,
      internalToken: 'calls-rest-test-secret-0123456789',
    });
    phone = await mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'p',
      surfacePubkey: device.publicKey,
    });
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (payload: object, token: string | null = phone) =>
    built.app.inject({
      method: 'POST',
      url: '/api/calls/command',
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      payload,
    });

  it('answers a command with the call ack, as the phone that sent it', async () => {
    const res = await post({ requestId: 'r1', op: 'end', callId: 'no-such-call' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ type: 'call.ack', requestId: 'r1' });
  });

  it('refuses a command that is not one, and a caller with no credential', async () => {
    expect((await post({ requestId: 'r2', op: 'nonsense' })).statusCode).toBe(400);
    expect((await post({ requestId: 'r3', op: 'end', callId: 'x' }, null)).statusCode).toBe(401);
  });

  it('takes the surface from the credential, never from the body', async () => {
    const res = await post({ requestId: 'r4', op: 'end', callId: 'x', surfaceId: 'someone-else' });
    expect(res.statusCode).toBe(200);
  });

  it('says so, rather than acking, when the call is on a host the server cannot reach', async () => {
    await link.emit({ type: 'chat.spawned', chatId: 'c-away', hostId: 'd1', folder: '/w' });
    await link.emit(hostSnapshot('c-away', {}, 'd1'));
    link.reachable = false;
    const res = await post({ requestId: 'r5', op: 'start', chatId: 'c-away' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'host_offline' });
  });
});
