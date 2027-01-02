// Who may let another app in: a person on an app. What an agent can read on disk, a terminal's credential or
// one issued for the server's own machine, lets no other in. The machine's own pairs the first app (spec/10 § Surface linking).

import { accessBody } from '../helpers/access-body.js';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { generateUserKeypair, mintSurfaceCredential, signHostRegistration } from '@patch/auth';
import { askAdministrator } from '../../src/administrator.js';
import { personsApp } from '../../src/caller/caller.js';
import { RELAY_MARKER } from '../../src/edge/index.js';
import { LOCAL_ADMIN_HEADER } from '../../src/local-admin.js';
import { LOCAL_ADMIN_TOKEN, openServerSecrets } from '../../src/server-secrets.js';
import type { RelayService } from '../../src/relay-service.js';
import { callerRig } from '../helpers/caller-rig.js';

type Headers = { authorization: string };

/** This test's user stands in for root, and a folder of its own for the one only root writes to. */
const administrator = {
  dir: mkdtempSync(join(tmpdir(), 'patch-administrator-')),
  uid: process.getuid!(),
};
afterAll(() => rmSync(administrator.dir, { recursive: true, force: true }));

describe('letting another app in', () => {
  let rig: Awaited<ReturnType<typeof callerRig>>;
  afterEach(() => rig.close());

  const post = (headers: Record<string, string>, url: string, payload: object = {}) =>
    rig.app.inject({ method: 'POST', url, headers, payload });
  const pair = (headers: Headers) => post(headers, '/api/auth/pair/start');
  const secret = () => ({
    [LOCAL_ADMIN_HEADER]: openServerSecrets(rig.dataDir).get(LOCAL_ADMIN_TOKEN)!,
  });
  const pairHere = () => post(secret(), '/api/auth/local/pair');
  /** What a script on the server's machine is issued: a web credential, though no person's app. */
  const local = async (): Promise<Headers> => {
    const issued = await post(secret(), '/api/auth/local/credential', { label: 'Script' });
    expect(issued.statusCode, issued.body).toBe(200);
    return { authorization: `Bearer ${issued.json().credential}` };
  };

  it("the server's own machine pairs the first app, and no other on the secret alone", async () => {
    rig = await callerRig();
    for (const file of [await rig.surface('terminal'), await local()]) {
      expect((await pair(file)).json()).toMatchObject({ error: 'needs_person' });
    }
    expect((await pairHere()).statusCode).toBe(200);

    const phone = await rig.surface('mobile');
    const refused = await pairHere();
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'needs_administrator' });
    expect((await pair(phone)).statusCode).toBe(200);

    // Signing the app out does not make the next one the first.
    rig.registry.revokeSurface('srf-mobile');
    expect((await pairHere()).statusCode).toBe(403);
  });

  it('the administrator vouches for one more app at a time, and every other stays', async () => {
    rig = await callerRig({ administrator });
    const phone = await rig.surface('mobile');
    const code = askAdministrator(administrator);
    const vouched = () => post(secret(), '/api/auth/local/pair', { code });
    expect((await vouched()).statusCode).toBe(200);
    expect((await vouched()).json()).toMatchObject({ error: 'needs_administrator' });
    expect((await pair(phone)).statusCode).toBe(200);
  });

  it("the local administrator's routes take the secret and this machine, neither alone", async () => {
    rig = await callerRig({ administrator });
    await rig.surface('mobile');
    const elsewhere: { headers?: Record<string, string>; remoteAddress?: string }[] = [
      { headers: { 'x-forwarded-for': '192.0.2.1' } },
      { headers: { [RELAY_MARKER.name]: RELAY_MARKER.value } },
      { remoteAddress: '203.0.113.5' },
    ];
    for (const url of [
      '/api/auth/account',
      '/api/auth/local/credential',
      '/api/auth/local/pair',
      '/api/auth/local/recover',
    ]) {
      const ask = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
        rig.app.inject({ method: 'POST', url, headers, remoteAddress, payload: { label: 'x' } });
      for (const { headers, remoteAddress } of elsewhere) {
        const refused = await ask({ ...secret(), ...headers }, remoteAddress);
        expect(refused.statusCode, url).toBe(401);
      }
      expect((await ask({})).statusCode, url).toBe(401);
      expect((await ask({ [LOCAL_ADMIN_HEADER]: 'f'.repeat(64) })).statusCode, url).toBe(401);
    }
    expect(rig.registry.isSurfaceRevoked('srf-mobile')).toBe(false);
    const code = askAdministrator(administrator);
    expect((await post(secret(), '/api/auth/local/recover', { code })).statusCode).toBe(200);
  });

  it('recovery, which the machine’s administrator vouches for, leaves nothing that opened the account before it', async () => {
    rig = await callerRig({ administrator });
    const phone = await rig.surface('mobile');
    const terminal = await rig.surface('terminal');
    const held = [phone, terminal, await local(), await rig.host('host-a')];
    const hardware = ['voice-app', 'screen', 'tv', 'voice-device'] as const;
    for (const kind of hardware) await rig.surface(kind);

    // Ways in that were opened and not used yet.
    const nonce = (await pair(phone)).json().nonce;
    const joinCode = (await post(phone, '/api/auth/daemon/pair/start')).json().nonce;
    const asked = await post({}, '/api/auth/signin/request', {
      clientType: 'surface-web',
      deviceId: 'device-n',
      label: 'Chrome',
    });
    const { id, secret: askedWith } = asked.json();
    const { code } = (await post(phone, `/api/auth/signin/${id}/approve`)).json();
    expect([nonce, joinCode, code]).toEqual(Array(3).fill(expect.any(String)));

    const me = async (headers: Headers) =>
      (await rig.app.inject({ url: '/api/auth/me', headers })).statusCode;
    const recover = (headers: Record<string, string>, code: string) =>
      post(headers, '/api/auth/local/recover', { code });
    const code1 = askAdministrator(administrator);
    for (const headers of [{ [LOCAL_ADMIN_HEADER]: 'wrong' }, terminal]) {
      expect((await recover(headers, code1)).statusCode).toBe(401);
    }
    // The secret alone, which an agent run by the server's user can read, recovers nothing.
    const held1 = secret();
    expect((await recover(held1, 'a'.repeat(64))).json()).toMatchObject({
      error: 'needs_administrator',
    });
    for (const headers of held) expect(await me(headers)).toBe(200);

    const signedWith = rig.registry.getAccountPrivateKey();
    const done = await recover(held1, code1);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ signedOut: 7, hostsRemoved: 1 });
    for (const headers of held) expect(await me(headers)).toBe(401);
    expect(rig.registry.listSurfaces().filter((s) => s.revoked !== true)).toEqual([]);

    const { publicKey, privateKey } = generateUserKeypair();
    const redeem = (pairing: string) =>
      post({}, '/api/auth/pair/complete', {
        nonce: pairing,
        devicePublicKey: publicKey,
        clientType: 'surface-mobile',
        deviceId: 'device-1',
      });
    expect((await redeem(nonce)).statusCode).toBe(400);
    const joining = { nonce: joinCode, hostId: 'host-b', label: 'B', publicKey };
    const joined = await post({}, '/api/auth/daemon/register/complete', {
      ...joining,
      signature: signHostRegistration(joining, privateKey),
    });
    expect(joined.json()).toMatchObject({ code: 'nonce_unknown' });
    const signedIn = await post({}, `/api/auth/signin/${id}/redeem`, { secret: askedWith, code });
    expect(signedIn.json()).not.toHaveProperty('credential');
    // Only the window recovery opened pairs anything.
    const paired = await redeem(done.json().nonce);
    expect(paired.statusCode).toBe(200);
    expect(await me({ authorization: `Bearer ${paired.json().credential}` })).toBe(200);
    // One window, for one app: the machine still pairs no other.
    expect((await pairHere()).statusCode).toBe(403);
    // Whoever kept the keys makes nothing with them, for the new app or a computer added again.
    expect((await post(held1, '/api/auth/local/pair')).statusCode).toBe(401);
    expect(rig.registry.getAccountPrivateKey()).not.toBe(signedWith);
    const { surfaceId } = paired.json();
    const minted = await mintSurfaceCredential({
      userPrivateKey: signedWith!,
      surfaceId,
      surfaceKind: 'mobile',
      label: 'copy',
    });
    expect(await me({ authorization: `Bearer ${minted}` })).toBe(401);
    expect(await me(await rig.host('host-a'))).toBe(401);
  });

  it('the administrator vouches for one recovery, soon after', async () => {
    rig = await callerRig({ administrator });
    const recover = async (code: string) =>
      (await post(secret(), '/api/auth/local/recover', { code })).statusCode;
    const code = askAdministrator(administrator);
    expect(await recover(code)).toBe(200);
    // The new secret is as readable as the old one was, and the file is still there.
    expect(await recover(code)).toBe(403);
    const old = askAdministrator(administrator);
    const file = `patch-recover-${createHash('sha256').update(old).digest('hex')}`;
    const tenMinutesAgo = Date.now() / 1000 - 600;
    utimesSync(join(administrator.dir, file), tenMinutesAgo, tenMinutesAgo);
    expect(await recover(old)).toBe(403);
  });

  it('recovery ends a way in being opened as it runs, and a request whose body has not all come', async () => {
    let claiming = (): void => {};
    let claimed = (): void => {};
    const waiting = new Promise<void>((r) => (claiming = r));
    rig = await callerRig({
      administrator,
      relay: {
        info: () => ({ url: 'wss://relay.test', channel: 'c'.repeat(22), serverKey: 'k' }),
        claimSlot: () => {
          claiming();
          return new Promise<void>((r) => (claimed = r));
        },
      } as unknown as RelayService,
    });
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
    const phone = await rig.surface('mobile');
    const held = secret();
    const opening = post(phone, '/api/auth/pair/start', { short: true });
    await waiting;
    /** Sends all of a request but the end of its body, and returns what sends that. */
    const begin = async (headers: Record<string, string>, path: string) => {
      const { port } = rig.app.server.address() as AddressInfo;
      const body = '{"label":"x"}';
      const req = request({
        port,
        host: '127.0.0.1',
        method: 'POST',
        path,
        headers: { ...headers, 'content-type': 'application/json', 'content-length': body.length },
      });
      const status = new Promise<number>((done, fail) => {
        req.on('response', (res) => done(res.resume().statusCode!)).on('error', fail);
      });
      const reached = once(rig.app.server, 'request');
      req.write(body.slice(0, 5));
      await reached;
      // The same caller let in again, so the first has been.
      await post(headers, path, { label: 'y' });
      return () => {
        req.end(body.slice(5));
        return status;
      };
    };
    const parked = [
      await begin(phone, '/api/auth/pair/start'),
      await begin(held, '/api/auth/local/credential'),
    ];

    const code = askAdministrator(administrator);
    expect((await post(held, '/api/auth/local/recover', { code })).statusCode).toBe(200);
    claimed();
    const paired = await post({}, '/api/auth/pair/complete', {
      nonce: (await opening).json().nonce,
      devicePublicKey: generateUserKeypair().publicKey,
      clientType: 'surface-mobile',
      deviceId: 'device-1',
    });
    expect(paired.statusCode).toBe(400);
    for (const finish of parked) expect(await finish()).toBe(401);
  });

  it('adds nothing to the account that was being signed when it was recovered', async () => {
    rig = await callerRig();
    let recorded = false;
    const signing = rig.registry.signFor(
      async () => rig.registry.replaceKeys(),
      () => (recorded = true),
    );
    await expect(signing).rejects.toThrow(/recovered while/);
    expect(recorded).toBe(false);
  });

  it('a sign-in is approved from an app, not from a terminal or a local credential', async () => {
    rig = await callerRig();
    const asked = await post({}, '/api/auth/signin/request', {
      clientType: 'surface-web',
      deviceId: 'device-n',
      label: 'Chrome',
    });
    const url = `/api/auth/signin/${asked.json().id}/approve`;
    for (const headers of [await rig.surface('terminal'), await local()]) {
      const refused = await post(headers, url);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ error: 'needs_person' });
    }
    const allowed = await post(await rig.surface('web'), url);
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toHaveProperty('code');
  });

  it('a screen, which anyone in the house may touch, answers no card and lets nothing in', async () => {
    rig = await callerRig();
    const screen = await rig.surface('screen');
    expect(personsApp(rig.registry, 'srf-screen')).toBeUndefined();
    for (const url of ['/api/auth/pair/start', '/api/devices', '/api/hooks']) {
      expect((await post(screen, url)).statusCode, url).toBe(403);
    }
  });

  it('the settings that say what agents may do are changed only in an app', async () => {
    rig = await callerRig();
    const patch = (headers: Headers, url: string, payload: object) =>
      rig.app.inject({ method: 'PATCH', url, headers, payload });
    const web = await rig.surface('web');
    for (const url of ['/api/settings', '/api/settings/shared']) {
      for (const headers of [
        await rig.surface('terminal'),
        await rig.surface('screen'),
        await rig.surface('tv'),
        await rig.surface('voice-device'),
        await rig.surface('voice-app'),
        await local(),
      ]) {
        const refused = await patch(headers, url, accessBody('always'));
        expect(refused.statusCode, url).toBe(403);
      }
      const old = await patch(web, url, { agentsControlChats: true });
      expect(old.statusCode, url).toBe(400);
      expect(old.json(), url).toMatchObject({ error: 'app_too_old' });
      expect((await patch(web, url, accessBody('always'))).statusCode).toBe(200);
      const read = await rig.app.inject({ url: '/api/settings/shared', headers: web });
      expect(read.json().settings).toMatchObject({
        sensitiveActions: 'always',
        agentsControlChats: true,
      });
      expect((await patch(web, url, accessBody('ask'))).statusCode).toBe(200);
      const back = await rig.app.inject({ url: '/api/settings/shared', headers: web });
      expect(back.json().settings).toMatchObject({ agentsControlChats: false });
    }
  });
});
