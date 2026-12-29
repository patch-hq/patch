// Who may let another app in: a person on an app. What an agent can read on disk, a terminal's credential or
// one issued for the server's own machine, lets no other in. The machine's own pairs the first app (spec/10 § Surface linking).

import { afterEach, describe, expect, it } from 'vitest';
import { generateUserKeypair, signHostRegistration } from '@patch/auth';
import { personsApp } from '../../src/caller/caller.js';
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
  /** What a script on the server's machine is issued: a web credential, though no person's app. */
  const local = async (): Promise<Headers> => {
    const secret = openServerSecrets(rig.dataDir).get(LOCAL_ADMIN_TOKEN)!;
    const issued = await post({ [LOCAL_ADMIN_HEADER]: secret }, '/api/auth/local/credential', {
      label: 'Script',
    });
    expect(issued.statusCode, issued.body).toBe(200);
    return { authorization: `Bearer ${issued.json().credential}` };
  };

  it('a local credential pairs the first app, and none once there is one; a terminal pairs none', async () => {
    rig = await callerRig();
    const terminal = await rig.surface('terminal');
    const script = await local();
    expect((await pair(terminal)).json()).toMatchObject({ error: 'needs_person' });
    expect((await pair(script)).statusCode).toBe(200);

    const phone = await rig.surface('mobile');
    const refused = await pair(script);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'needs_app' });
    expect((await pair(phone)).statusCode).toBe(200);

    // Signing the app out does not make the next one the first.
    rig.registry.revokeSurface('srf-mobile');
    expect((await pair(script)).statusCode).toBe(403);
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

    const secret = openServerSecrets(rig.dataDir).get(LOCAL_ADMIN_TOKEN)!;
    const done = await recover({ [LOCAL_ADMIN_HEADER]: secret });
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
  });

  it('a sign-in is approved from an app, not from a terminal or a local credential', async () => {
    rig = await callerRig();
    const asked = await post({}, '/api/auth/signin/request', {
      clientType: 'surface-web',
      deviceId: 'device-n',
      label: 'Chrome',
    });
    const url = `/api/auth/signin/${asked.json().id}/approve`;
    for (const [headers, error] of [
      [await rig.surface('terminal'), 'needs_person'],
      [await local(), 'needs_app'],
    ] as const) {
      const refused = await post(headers, url);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ error });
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
