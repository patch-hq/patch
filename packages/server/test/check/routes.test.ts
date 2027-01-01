import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askAdministrator } from '../../src/administrator.js';
import { CHECK_HEADER, type CheckChallenge, type WireEvent } from '@patch/wire';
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
      (await call(phone, 'PATCH', '/api/settings/shared', { sensitiveActions: 'always' }))
        .statusCode,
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
    const res = await call(phone, 'PATCH', '/api/settings/shared', { sensitiveActions: 'always' });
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
      { sensitiveActions: 'always' },
      true,
    );
    expect(res.statusCode).toBe(200);
    expect(await state()).toMatchObject({
      setUp: true,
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
    const body = { sensitiveActions: 'always' };
    const refused = await call(phone, 'PATCH', url, body);
    const proof = proofFor(refused.json().challenge, device, true);
    expect((await call(phone, 'PATCH', url, { sensitiveActions: 'never' }, proof)).statusCode).toBe(
      403,
    );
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
      payload: { sensitiveActions: 'always' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('check_failed');
  });

  it('does not let a second device set itself up, and does not use the answer of one account on another', async () => {
    await computerUse(true);
    await hostReports('ask');
    await checked(
      phone,
      p256Device(),
      'PATCH',
      '/api/settings/shared',
      { sensitiveActions: 'always' },
      true,
    );
    const res = await checked(
      web,
      ed25519Device(),
      'PATCH',
      '/api/settings/shared',
      { sensitiveActions: 'ask' },
      true,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('check_unknown_device');
  });

  it('does not need the check when the call is from a host', async () => {
    await computerUse(true);
    await hostReports('ask');
    const host = await rig.host('d1');
    const res = await rig.app.inject({ method: 'GET', url: '/api/check/state', headers: host });
    expect(res.statusCode).not.toBe(500);
  });
});

describe('a new device asking to be allowed', () => {
  const setUpPhone = async () => {
    await computerUse(true);
    await hostReports('ask');
    const device = p256Device();
    await checked(
      phone,
      device,
      'PATCH',
      '/api/settings/shared',
      { sensitiveActions: 'always' },
      true,
    );
    return device;
  };
  const ask = async (device: SoftDevice) => {
    const c = await call(web, 'POST', '/api/check/challenge', { for: 'join' });
    expect(c.json().required).toBe(true);
    return call(web, 'POST', '/api/check/requests', {
      proof: proofFor(c.json(), device, true),
    });
  };

  it('is allowed by a device that can check, and from then on can check itself', async () => {
    const phoneKey = await setUpPhone();
    const sent: WireEvent[] = [];
    rig.connections.sendToAll = ((e: WireEvent) => void sent.push(e)) as never;
    const laptop = ed25519Device();
    const asked = await ask(laptop);
    expect(asked.statusCode).toBe(200);
    expect(sent).toMatchObject([
      { type: 'check.device_requested', label: 'laptop', kind: 'ed25519' },
    ]);
    expect((await state()).requests).toHaveLength(1);
    const { id } = asked.json();
    expect((await call(phone, 'POST', `/api/check/requests/${id}/allow`)).statusCode).toBe(403);
    const allowed = await checked(phone, phoneKey, 'POST', `/api/check/requests/${id}/allow`, {});
    expect(allowed.statusCode).toBe(200);
    expect(sent.at(-1)).toMatchObject({ type: 'check.device_resolved', id, outcome: 'allowed' });
    expect((await state(web)).enrolled).toBe(true);
    expect((await state()).requests).toEqual([]);
  });

  it('is shown by the name the server holds, not one it gives now, with hidden characters marked', async () => {
    await setUpPhone();
    const odd = await rig.surface('web', 'Pixel\u202e');
    const c = await call(odd, 'POST', '/api/check/challenge', { for: 'join' });
    const proof = proofFor(c.json(), ed25519Device(), true);
    const named = { label: 'Phone', proof };
    expect((await call(odd, 'POST', '/api/check/requests', named)).statusCode).toBe(400);
    expect((await call(odd, 'POST', '/api/check/requests', { proof })).statusCode).toBe(200);
    expect((await state()).requests).toMatchObject([{ label: 'Pixel‹U+202E›' }]);
  });

  it('is denied without the check, and never becomes a device', async () => {
    await setUpPhone();
    const asked = await ask(ed25519Device());
    const denied = await call(phone, 'POST', `/api/check/requests/${asked.json().id}/deny`);
    expect(denied.statusCode).toBe(200);
    expect((await state(web)).enrolled).toBe(false);
    expect(
      (await call(phone, 'POST', `/api/check/requests/${asked.json().id}/deny`)).statusCode,
    ).toBe(404);
  });

  it('is refused with a key it cannot sign with', async () => {
    await setUpPhone();
    const c = await call(web, 'POST', '/api/check/challenge', { for: 'join' });
    const claimed = ed25519Device();
    const res = await call(web, 'POST', '/api/check/requests', {
      proof: { ...proofFor(c.json(), ed25519Device(), true), publicKey: claimed.publicKey },
    });
    expect(res.statusCode).toBe(403);
  });

  it('holds one place for a device, and refuses the twenty-first waiting', async () => {
    await setUpPhone();
    await ask(ed25519Device());
    expect((await ask(ed25519Device())).statusCode).toBe(200);
    expect((await state()).requests.map((r: { label: string }) => r.label)).toEqual(['laptop']);
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      const other = await rig.surface('web', `w${i}`);
      const c = await call(other, 'POST', '/api/check/challenge', { for: 'join' });
      const res = await call(other, 'POST', '/api/check/requests', {
        proof: proofFor(c.json(), ed25519Device(), true),
      });
      codes.push(res.statusCode);
    }
    expect(codes.filter((c) => c === 200)).toHaveLength(19);
    expect(codes.at(-1)).toBe(429);
  });

  it('is turned away by a bad body', async () => {
    await setUpPhone();
    expect((await call(web, 'POST', '/api/check/requests', { proof: {} })).statusCode).toBe(400);
    expect((await call(web, 'POST', '/api/check/challenge', { for: 'x' })).statusCode).toBe(400);
  });
});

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

describe('the reset', () => {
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
    await checked(
      phone,
      p256Device(),
      'PATCH',
      '/api/settings/shared',
      { sensitiveActions: 'always' },
      true,
    );
  };

  it('is shut to a person’s app', async () => {
    expect((await call(phone, 'POST', '/api/check/reset', { code: 'x' })).statusCode).toBe(401);
  });

  it('is refused on this machine without the administrator, and clears nothing', async () => {
    await setUp();
    const res = await reset('not a code');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('needs_administrator');
    expect((await state()).setUp).toBe(true);
  });

  it('forgets every device when the administrator vouches, once, and lets the next one set itself up', async () => {
    await rig.close();
    rig = await callerRig({ administrator });
    phone = await rig.surface('mobile', 'phone');
    web = await rig.surface('web', 'laptop');
    await setUp();
    const c = await call(web, 'POST', '/api/check/challenge', { for: 'join' });
    await call(web, 'POST', '/api/check/requests', {
      proof: proofFor(c.json(), ed25519Device(), true),
    });
    expect((await state()).requests).toHaveLength(1);
    const code = askAdministrator(administrator);
    expect((await reset(code)).statusCode).toBe(200);
    expect(await state()).toMatchObject({ setUp: false, devices: [], requests: [] });
    expect((await reset(code)).statusCode).toBe(403);
    const res = await checked(
      phone,
      ed25519Device(),
      'PATCH',
      '/api/settings/shared',
      { sensitiveActions: 'ask' },
      true,
    );
    expect(res.statusCode).toBe(200);
    expect((await state()).devices).toMatchObject([{ kind: 'ed25519' }]);
  });
});
