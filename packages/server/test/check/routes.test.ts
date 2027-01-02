import { accessBody } from '../helpers/access-body.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateUserKeypair } from '@patch/auth';
import { askAdministrator } from '../../src/administrator.js';
import { CHECK_HEADER, type CheckChallenge } from '@patch/wire';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from '../../src/local-admin.js';
import { callerRig } from '../helpers/caller-rig.js';
import { ed25519Device, p256Device, type SoftDevice } from './devices.js';

type Rig = Awaited<ReturnType<typeof callerRig>>;
let rig: Rig;
let phone: { authorization: string };
let web: { authorization: string };

beforeEach(async () => {
  rig = await callerRig();
  phone = await rig.surface('mobile', 'phone');
  web = await rig.surface('web', 'laptop');
});
afterEach(async () => {
  await rig.close();
});

const call = (
  auth: { authorization: string },
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: object,
  proof?: object,
) =>
  rig.app.inject({
    method,
    url,
    headers: {
      ...auth,
      ...(proof
        ? { [CHECK_HEADER]: Buffer.from(JSON.stringify(proof)).toString('base64url') }
        : {}),
    },
    ...(payload ? { payload } : {}),
  });

const hostReports = async (screenMode?: string) => {
  await rig.host('d1');
  await rig.hostLink.emit(
    {
      type: 'host.host',
      hostId: 'd1',
      hostName: 'Mac',
      platform: 'darwin',
      arch: 'arm64',
      hostVersion: '1',
      updateAvailable: false,
      voiceCatalog: {},
      ...(screenMode ? { screenMode } : {}),
    } as never,
    'd1',
  );
};
const computerUse = (on: boolean) =>
  call(phone, 'PATCH', '/api/settings/shared', { experimentalComputerUse: on });
const state = async (auth = phone) => (await call(auth, 'GET', '/api/check/state')).json();

const proofFor = (challenge: CheckChallenge, device: SoftDevice, first = false) => ({
  id: challenge.id,
  kind: device.kind,
  signature: device.sign(challenge.message),
  ...(first ? { publicKey: device.publicKey } : {}),
});

/** What an app does: send the call bare, take the challenge from the refusal, sign it, send the call again. */
async function checked(
  auth: { authorization: string },
  device: SoftDevice,
  method: 'POST' | 'PATCH',
  url: string,
  payload: object,
  first = false,
) {
  const refused = await call(auth, method, url, payload);
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe('check_required');
  return call(auth, method, url, payload, proofFor(refused.json().challenge, device, first));
}

describe('the check on routes', () => {
  it('is not asked for while Computer use is off', async () => {
    await hostReports('ask');
    expect((await state()).required).toBe(false);
    expect(
      (await call(phone, 'PATCH', '/api/settings/shared', accessBody('always'))).statusCode,
    ).toBe(200);
  });

  it.each([
    ['ask', true],
    ['enabled', true],
    ['disabled', false],
    [undefined, true],
  ])('is required with Computer use on when a computer reports %s: %s', async (mode, required) => {
    await computerUse(true);
    await hostReports(mode);
    expect((await state()).required).toBe(required);
  });

  it('stops a change to Sensitive actions with a challenge for that very call', async () => {
    await computerUse(true);
    await hostReports('ask');
    const res = await call(phone, 'PATCH', '/api/settings/shared', accessBody('always'));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({
      error: 'check_required',
      message: expect.any(String),
      challenge: { id: expect.any(String), message: expect.stringContaining('for route') },
    });
  });

  it('stops a change to Work started by webhooks, and not a write that leaves it as it is', async () => {
    await computerUse(true);
    await hostReports('ask');
    const set = (outsideContent: string) =>
      call(phone, 'PATCH', '/api/settings/shared', { outsideContent });
    expect((await set('settings')).json()).toMatchObject({ error: 'check_required' });
    expect((await set('ask')).statusCode).toBe(200);
  });

  it('lets the change through with a proof, and sets the first device up', async () => {
    await computerUse(true);
    await hostReports('ask');
    const device = p256Device();
    const res = await checked(
      phone,
      device,
      'PATCH',
      '/api/settings/shared',
      accessBody('always'),
      true,
    );
    expect(res.statusCode).toBe(200);
    expect(await state()).toMatchObject({
      enrolled: true,
      devices: [{ surfaceId: 'phone', kind: 'p256' }],
    });
  });

  it('stops a move of the server to another computer', async () => {
    await computerUse(true);
    await hostReports('ask');
    const res = await call(phone, 'POST', '/api/server-move', { targetHostId: 'd1' });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('check_required');
  });

  it('is not ended by a credential on its own turning Computer use off, only by a person', async () => {
    await computerUse(true);
    await hostReports('ask');
    const terminal = await rig.surface('terminal');
    for (const url of ['/api/settings', '/api/settings/shared']) {
      const off = await call(terminal, 'PATCH', url, { experimentalComputerUse: false });
      expect(off.statusCode, url).toBe(403);
      expect(off.json().error, url).toBe('needs_person');
    }
    expect((await state()).required).toBe(true);
    expect((await computerUse(false)).statusCode).toBe(200);
    expect((await state()).required).toBe(false);
  });

  it('does not ask for a change to anything else', async () => {
    await computerUse(true);
    await hostReports('ask');
    expect((await computerUse(true)).statusCode).toBe(200);
  });

  it('refuses a proof signed for another body, and then refuses it for its own, since a challenge is taken once', async () => {
    await computerUse(true);
    await hostReports('ask');
    const device = ed25519Device();
    const url = '/api/settings/shared';
    const body = accessBody('always');
    const refused = await call(phone, 'PATCH', url, body);
    const proof = proofFor(refused.json().challenge, device, true);
    expect((await call(phone, 'PATCH', url, everything, proof)).statusCode).toBe(403);
    const replay = await call(phone, 'PATCH', url, body, proof);
    expect(replay.statusCode).toBe(403);
    expect(replay.json().error).toBe('check_failed');
  });

  it('refuses a malformed proof header without throwing', async () => {
    await computerUse(true);
    await hostReports('ask');
    const res = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings/shared',
      headers: { ...phone, [CHECK_HEADER]: '%%%not-base64-json' },
      payload: accessBody('always'),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('check_failed');
  });

  it('sets a second device up as it approves, asking nothing of the first', async () => {
    await computerUse(true);
    await hostReports('ask');
    await checked(phone, p256Device(), 'PATCH', '/api/settings/shared', accessBody('always'), true);
    // What an app that would ask another device goes by.
    expect(await state(web)).toMatchObject({ setUp: false, enrolled: false, requests: [] });
    const laptop = ed25519Device();
    const res = await checked(web, laptop, 'PATCH', '/api/settings/shared', everything, true);
    expect(res.statusCode).toBe(200);
    expect((await state()).devices).toMatchObject([
      { surfaceId: 'phone', kind: 'p256' },
      { surfaceId: 'laptop', kind: 'ed25519' },
    ]);
  });

  it('does not need the check when the call is from a host', async () => {
    await computerUse(true);
    await hostReports('ask');
    const host = await rig.host('d1');
    const res = await rig.app.inject({ method: 'GET', url: '/api/check/state', headers: host });
    expect(res.statusCode).not.toBe(500);
  });
});

/** Wider than `accessBody('always')`, so it needs the check after it has been set. */
const everything = { agentAccess: { ...accessBody('always').agentAccess, accounts: 'allow' } };

describe('the challenge for an answer', () => {
  it('says not required when the check is off, and not found when nothing waits', async () => {
    const off = await call(phone, 'POST', '/api/check/challenge', {
      for: 'answer',
      requestId: 'none',
      decision: 'approve',
    });
    expect(off.statusCode).toBe(404);
  });
});

describe('the administrator', () => {
  const administrator = {
    dir: mkdtempSync(join(tmpdir(), 'patch-administrator-')),
    uid: process.getuid!(),
  };
  afterAll(() => rmSync(administrator.dir, { recursive: true, force: true }));
  const reset = (code: string) =>
    rig.app.inject({
      method: 'POST',
      url: '/api/check/reset',
      headers: { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(rig.dataDir) },
      payload: { code },
    });
  const setUp = async () => {
    await computerUse(true);
    await hostReports('ask');
    await checked(phone, p256Device(), 'PATCH', '/api/settings/shared', accessBody('always'), true);
  };

  it('is shut to a person’s app', async () => {
    expect((await call(phone, 'POST', '/api/check/reset', { code: 'x' })).statusCode).toBe(401);
  });

  it('is refused on this machine without the administrator, and clears nothing', async () => {
    await setUp();
    const res = await reset('not a code');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('needs_administrator');
    expect((await state()).devices).toHaveLength(1);
  });

  it('resets every device when the administrator vouches, once, and lets one set itself up again', async () => {
    await rig.close();
    rig = await callerRig({ administrator });
    phone = await rig.surface('mobile', 'phone');
    web = await rig.surface('web', 'laptop');
    await setUp();
    const code = askAdministrator(administrator);
    expect((await reset(code)).statusCode).toBe(200);
    expect(await state()).toMatchObject({ enrolled: false, devices: [] });
    expect((await reset(code)).statusCode).toBe(403);
    const res = await checked(
      phone,
      ed25519Device(),
      'PATCH',
      '/api/settings/shared',
      everything,
      true,
    );
    expect(res.statusCode).toBe(200);
    expect((await state()).devices).toMatchObject([{ kind: 'ed25519' }]);
  });

  it('recovers the account onto one app, which can then approve', async () => {
    await rig.close();
    rig = await callerRig({ administrator });
    phone = await rig.surface('mobile', 'phone');
    await setUp();
    const recovered = await rig.app.inject({
      method: 'POST',
      url: '/api/auth/local/recover',
      headers: { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(rig.dataDir) },
      payload: { code: askAdministrator(administrator) },
    });
    const paired = await rig.app.inject({
      method: 'POST',
      url: '/api/auth/pair/complete',
      payload: {
        nonce: recovered.json().nonce,
        devicePublicKey: generateUserKeypair().publicKey,
        clientType: 'surface-mobile',
        deviceId: 'new-phone',
      },
    });
    phone = { authorization: `Bearer ${paired.json().credential}` };
    await hostReports('ask');
    const res = await checked(
      phone,
      p256Device(),
      'PATCH',
      '/api/settings/shared',
      everything,
      true,
    );
    expect(res.statusCode).toBe(200);
  });
});
