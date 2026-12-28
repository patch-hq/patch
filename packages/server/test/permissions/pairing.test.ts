// Who may let another app in: a person on an app. What an agent can read on disk, a terminal's credential or
// one issued for the server's own machine, pairs the account's first app and no other (spec/10 § Surface linking).

import { afterEach, describe, expect, it } from 'vitest';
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

  it('a terminal and a local credential pair the first app, and none once there is one', async () => {
    rig = await callerRig();
    const onDisk = [await rig.surface('terminal'), await local()];
    for (const headers of onDisk) expect((await pair(headers)).statusCode).toBe(200);

    const phone = await rig.surface('mobile');
    for (const headers of onDisk) {
      const refused = await pair(headers);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ error: 'needs_app' });
    }
    expect((await pair(phone)).statusCode).toBe(200);

    // Signing the app out does not make the next one the first.
    rig.registry.revokeSurface('srf-mobile');
    for (const headers of onDisk) expect((await pair(headers)).statusCode).toBe(403);
  });

  it('recovery, for whoever holds the local secret, ends every app and leaves the terminals', async () => {
    rig = await callerRig();
    const apps = [
      await rig.surface('mobile'),
      await rig.surface('web'),
      await rig.surface('voice-app'),
    ];
    const kept = [await rig.surface('terminal'), await local()];
    const me = async (headers: Headers) =>
      (await rig.app.inject({ url: '/api/auth/me', headers })).statusCode;
    const recover = (headers: Record<string, string>) => post(headers, '/api/auth/local/recover');
    for (const headers of [{ [LOCAL_ADMIN_HEADER]: 'wrong' }, kept[0]!]) {
      expect((await recover(headers)).statusCode).toBe(401);
    }
    for (const headers of apps) expect(await me(headers)).toBe(200);

    const secret = openServerSecrets(rig.dataDir).get(LOCAL_ADMIN_TOKEN)!;
    const done = await recover({ [LOCAL_ADMIN_HEADER]: secret });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ signedOut: 3, nonce: expect.any(String) });
    for (const headers of apps) expect(await me(headers)).toBe(401);
    for (const headers of kept) expect(await me(headers)).toBe(200);

    // One window, for one app: a terminal still pairs no other.
    expect((await pair(kept[0]!)).statusCode).toBe(403);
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
      expect(refused.json()).toMatchObject({ error: 'needs_app' });
    }
    const allowed = await post(await rig.surface('web'), url);
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toHaveProperty('code');
  });

  it('a screen, which counts as an app, is added only from an app', async () => {
    rig = await callerRig();
    const add = (headers: Headers, kind: string) =>
      post(headers, '/api/devices', { label: 'Kitchen', kind });
    const terminal = await rig.surface('terminal');
    expect((await add(terminal, 'screen')).statusCode).toBe(403);
    expect((await add(terminal, 'voice-device')).statusCode).toBe(200);
    expect((await add(await rig.surface('web'), 'screen')).statusCode).toBe(200);
  });

  it('adding a computer still takes a terminal', async () => {
    rig = await callerRig();
    await rig.surface('mobile');
    const terminal = await rig.surface('terminal');
    expect((await post(terminal, '/api/auth/daemon/pair/start')).statusCode).toBe(200);
  });

  it('the settings that say what agents may do are changed only in an app', async () => {
    rig = await callerRig();
    const patch = (headers: Headers, url: string, payload: object) =>
      rig.app.inject({ method: 'PATCH', url, headers, payload });
    const web = await rig.surface('web');
    for (const url of ['/api/settings', '/api/settings/shared']) {
      for (const headers of [await rig.surface('terminal'), await local()]) {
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
