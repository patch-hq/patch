// Who may let another app in: a person on an app. What an agent can read on disk, a terminal's credential or
// one issued for the server's own machine, lets no other in. The machine's own pairs the first app (spec/10 § Surface linking).

import { afterEach, describe, expect, it } from 'vitest';
import { generateUserKeypair, signHostRegistration } from '@patch/auth';
import { personsApp } from '../../src/caller/caller.js';
import { RELAY_MARKER } from '../../src/edge/index.js';
import { LOCAL_ADMIN_HEADER } from '../../src/local-admin.js';
import { LOCAL_ADMIN_TOKEN, openServerSecrets } from '../../src/server-secrets.js';
import { callerRig } from '../helpers/caller-rig.js';

type Headers = { authorization: string };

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

  it("the server's own machine pairs the first app, and none once there has been one", async () => {
    rig = await callerRig();
    for (const file of [await rig.surface('terminal'), await local()]) {
      expect((await pair(file)).json()).toMatchObject({ error: 'needs_person' });
    }
    expect((await pairHere()).statusCode).toBe(200);

    const phone = await rig.surface('mobile');
    const refused = await pairHere();
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'needs_app' });
    expect((await pair(phone)).statusCode).toBe(200);

    // Signing the app out does not make the next one the first.
    rig.registry.revokeSurface('srf-mobile');
    expect((await pairHere()).statusCode).toBe(403);
  });

  it("the local administrator's routes take the secret and this machine, neither alone", async () => {
    rig = await callerRig();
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
    expect((await post(secret(), '/api/auth/local/recover')).statusCode).toBe(200);
  });

  it('recovery, for whoever holds the local secret, leaves nothing that opened the account before it', async () => {
    rig = await callerRig();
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
    const recover = (headers: Record<string, string>) => post(headers, '/api/auth/local/recover');
    for (const headers of [{ [LOCAL_ADMIN_HEADER]: 'wrong' }, terminal]) {
      expect((await recover(headers)).statusCode).toBe(401);
    }
    for (const headers of held) expect(await me(headers)).toBe(200);

    const done = await recover(secret());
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
    expect((await redeem(done.json().nonce)).statusCode).toBe(200);
    // One window, for one app: the machine still pairs no other.
    expect((await pairHere()).statusCode).toBe(403);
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
        const refused = await patch(headers, url, { sensitiveActions: 'always' });
        expect(refused.statusCode, url).toBe(403);
      }
      const old = await patch(web, url, { agentsControlChats: true });
      expect(old.statusCode, url).toBe(400);
      expect(old.json(), url).toMatchObject({ error: 'app_too_old' });
      expect((await patch(web, url, { sensitiveActions: 'always' })).statusCode).toBe(200);
      const read = await rig.app.inject({ url: '/api/settings/shared', headers: web });
      expect(read.json().settings).toMatchObject({
        sensitiveActions: 'always',
        agentsControlChats: true,
      });
      expect((await patch(web, url, { sensitiveActions: 'ask' })).statusCode).toBe(200);
      const back = await rig.app.inject({ url: '/api/settings/shared', headers: web });
      expect(back.json().settings).toMatchObject({ agentsControlChats: false });
    }
  });
});
