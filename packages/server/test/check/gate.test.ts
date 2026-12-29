import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckProof, ScreenMode } from '@patch/wire';
import { CHALLENGE_LIFE_MS } from '../../src/check/challenges.js';
import { CheckDevices } from '../../src/check/devices.js';
import { CheckGate } from '../../src/check/gate.js';
import type { Subject } from '../../src/check/subject.js';
import { ed25519Device, p256Device, passkey, type SoftDevice } from './devices.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function build(account = 'acc') {
  const dir = mkdtempSync(join(tmpdir(), 'patch-check-'));
  dirs.push(dir);
  const state = {
    now: 1_000_000,
    on: true,
    modes: ['ask'] as (ScreenMode | undefined)[],
    revoked: new Set<string>(),
  };
  const file = join(dir, 'check-devices.json');
  const devices = new CheckDevices(file, (id) => state.revoked.has(id), { error() {}, info() {} });
  const warned: unknown[] = [];
  const gate = new CheckGate({
    now: () => state.now,
    accountId: () => account,
    computerUseOn: () => state.on,
    hostModes: () => state.modes,
    labelOf: (id) => `Label ${id}`,
    devices,
    log: { warn: (o: unknown) => void warned.push(o) },
  });
  return { dir, file, state, devices, gate, warned };
}

const card = { title: 'Create a job' };
const answer = (decision = 'approve', digest = 'd1'): Subject => ({
  for: 'answer',
  value: { approvalId: 'a1', digest, card, decision },
});
const signed = (
  rig: ReturnType<typeof build>,
  device: SoftDevice,
  surfaceId: string,
  subject: Subject,
  first = false,
): CheckProof => {
  const challenge = rig.gate.challenge(surfaceId, subject);
  return {
    id: challenge.id,
    kind: device.kind,
    signature: device.sign(challenge.message),
    ...(first ? { publicKey: device.publicKey } : {}),
  };
};
const why = (checked: Awaited<ReturnType<CheckGate['verify']>>): string =>
  checked === 'ok' ? 'ok' : checked.error;

describe('when the check is required', () => {
  it.each([
    [false, ['ask'], false],
    [true, [], false],
    [true, ['ask'], true],
    [true, ['enabled'], true],
    [true, ['ask-when-in-use'], true],
    [true, ['disabled'], false],
    [true, ['disabled', 'ask'], true],
    [true, [undefined], true],
    [true, ['disabled', undefined], true],
  ] as const)('switch %s, computers %j: %s', (on, modes, required) => {
    const rig = build();
    rig.state.on = on;
    rig.state.modes = [...modes];
    expect(rig.gate.required()).toBe(required);
  });
});

describe('the message a device signs', () => {
  it('names the account, the device, the challenge and what is answered, line by line', () => {
    const rig = build('acc-1');
    const challenge = rig.gate.challenge('phone', answer());
    const lines = challenge.message.split('\n');
    expect(lines.slice(0, 2)).toEqual(['patch-check 1', 'account acc-1']);
    expect(lines[2]).toBe('device phone');
    expect(lines[3]).toMatch(new RegExp(`^challenge ${challenge.id} [A-Za-z0-9_-]{43}$`));
    expect(lines[4]).toBe(`expires ${challenge.expiresAt}`);
    expect(lines[5]).toBe('for answer');
    expect(lines[6]).toMatch(/^subject [0-9a-f]{64}$/);
    expect(lines).toHaveLength(7);
    expect(challenge.expiresAt).toBe(rig.state.now + CHALLENGE_LIFE_MS);
  });

  it('is the same subject whatever order its keys come in', () => {
    const rig = build();
    const a = rig.gate.challenge('phone', {
      for: 'route',
      value: { method: 'POST', route: 'r', params: { b: 1, a: 2 }, query: {}, body: null },
    });
    const b = rig.gate.challenge('phone', {
      for: 'route',
      value: { body: null, query: {}, params: { a: 2, b: 1 }, route: 'r', method: 'POST' },
    });
    expect(a.message.split('\n')[6]).toBe(b.message.split('\n')[6]);
  });
});

describe.each([
  ['a Mac or a phone (p256)', p256Device],
  ['a Linux app (ed25519)', ed25519Device],
])('%s', (_name, make) => {
  it('sets itself up in the step that asked, and is known after', async () => {
    const rig = build();
    const device = make();
    expect(await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer(), true))).toBe(
      'ok',
    );
    expect(rig.devices.setUp).toBe(true);
    expect(rig.devices.get('mac')).toMatchObject({ kind: device.kind, label: 'Label mac' });
    expect(await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer()))).toBe('ok');
  });

  it('is refused when the key that signed is not the one it set up with', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, make(), 'mac', answer(), true));
    const thief = make();
    expect(why(await rig.gate.verify('mac', answer(), signed(rig, thief, 'mac', answer())))).toBe(
      'check_failed',
    );
    expect(
      why(await rig.gate.verify('mac', answer(), signed(rig, thief, 'mac', answer(), true))),
    ).toBe('check_failed');
  });

  it('cannot use a proof twice', async () => {
    const rig = build();
    const device = make();
    await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer(), true));
    const proof = signed(rig, device, 'mac', answer());
    expect(await rig.gate.verify('mac', answer(), proof)).toBe('ok');
    expect(why(await rig.gate.verify('mac', answer(), proof))).toBe('check_failed');
  });

  it('cannot move a proof to another card, another answer or another request', async () => {
    const rig = build();
    const device = make();
    await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer(), true));
    const others: Subject[] = [
      answer('approve', 'another digest'),
      answer('approve_with_session_allow'),
      { for: 'answer', value: { approvalId: 'a2', digest: 'd1', card, decision: 'approve' } },
      {
        for: 'answer',
        value: { approvalId: 'a1', digest: 'd1', card: { title: 'x' }, decision: 'approve' },
      },
      { for: 'route', value: { method: 'POST', route: 'r', params: {}, query: {}, body: null } },
    ];
    for (const other of others) {
      expect(why(await rig.gate.verify('mac', other, signed(rig, device, 'mac', answer())))).toBe(
        'check_failed',
      );
    }
  });

  it('cannot use a challenge made for another device', async () => {
    const rig = build();
    const device = make();
    await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer(), true));
    const proof = signed(rig, device, 'phone', answer());
    expect(why(await rig.gate.verify('mac', answer(), proof))).toBe('check_failed');
  });

  it('cannot use a challenge that has run out', async () => {
    const rig = build();
    const device = make();
    const proof = signed(rig, device, 'mac', answer(), true);
    rig.state.now += CHALLENGE_LIFE_MS;
    expect(why(await rig.gate.verify('mac', answer(), proof))).toBe('check_failed');
    expect(rig.devices.setUp).toBe(false);
  });

  it('is not a device of another server that holds the same key', async () => {
    const device = make();
    const a = build('acc-a');
    const b = build('acc-b');
    await a.gate.verify('mac', answer(), signed(a, device, 'mac', answer(), true));
    await b.gate.verify('mac', answer(), signed(b, device, 'mac', answer(), true));
    const challenge = a.gate.challenge('mac', answer());
    const proof: CheckProof = {
      id: challenge.id,
      kind: device.kind,
      signature: device.sign(challenge.message),
    };
    expect(await a.gate.verify('mac', answer(), proof)).toBe('ok');
    const challengeA = a.gate.challenge('mac', answer());
    const onB = b.gate.challenge('mac', answer());
    expect(
      why(
        await b.gate.verify('mac', answer(), {
          id: onB.id,
          kind: device.kind,
          signature: device.sign(challengeA.message),
        }),
      ),
    ).toBe('check_failed');
  });
});

describe('a proof that is not one', () => {
  it.each([
    ['a signature of nothing', { signature: '' }],
    ['text that is not base64', { signature: '!!!' }],
    ['a key of the wrong length', { publicKey: 'AAAA' }],
    [
      'a point that is not on the curve',
      { publicKey: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url') },
    ],
  ])('is refused, not thrown: %s', async (_what, over) => {
    const rig = build();
    const device = p256Device();
    const proof = { ...signed(rig, device, 'mac', answer(), true), ...over } as CheckProof;
    expect(why(await rig.gate.verify('mac', answer(), proof))).toBe('check_failed');
    expect(rig.devices.setUp).toBe(false);
  });

  it('is refused when the device checks another way', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    const challenge = rig.gate.challenge('mac', answer());
    expect(
      why(
        await rig.gate.verify('mac', answer(), {
          id: challenge.id,
          kind: 'ed25519',
          signature: 'x',
        }),
      ),
    ).toBe('check_failed');
  });

  it('is asked for when none comes, with a challenge for that very request', async () => {
    const rig = build();
    const asked = await rig.gate.verify('mac', answer(), undefined);
    expect(asked).toMatchObject({ error: 'check_required', challenge: { id: expect.any(String) } });
    const { challenge } = asked as Exclude<typeof asked, 'ok'>;
    expect(challenge!.message).toContain('for answer');
    expect(challenge!.webauthn.userName).toBe('Label mac');
  });
});

describe('who may be first', () => {
  it('is whoever proves a key first, and then nobody else can set itself up', async () => {
    const rig = build();
    const a = p256Device();
    const b = ed25519Device();
    const results = await Promise.all([
      rig.gate.verify('mac', answer(), signed(rig, a, 'mac', answer(), true)),
      rig.gate.verify('linux', answer(), signed(rig, b, 'linux', answer(), true)),
    ]);
    expect(results.map(why).sort()).toEqual(['check_unknown_device', 'ok']);
    expect(rig.devices.list()).toHaveLength(1);
  });

  it('is not reopened when every device is gone', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    rig.state.revoked.add('mac');
    expect(rig.devices.list()).toEqual([]);
    const stranger = ed25519Device();
    expect(
      why(await rig.gate.verify('linux', answer(), signed(rig, stranger, 'linux', answer(), true))),
    ).toBe('check_unknown_device');
    expect(rig.devices.list()).toEqual([]);
  });

  it('is reopened by the reset, and by nothing else', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    rig.devices.reset();
    const next = ed25519Device();
    expect(
      await rig.gate.verify('linux', answer(), signed(rig, next, 'linux', answer(), true)),
    ).toBe('ok');
  });
});

describe('when the records cannot be read', () => {
  it('refuses everything, even a good proof, and leaves them as they were', async () => {
    const rig = build();
    const device = p256Device();
    await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer(), true));
    const { writeFileSync, readFileSync } = await import('node:fs');
    writeFileSync(rig.file, '{ not json');
    const broken = new CheckDevices(rig.file, () => false, { error() {}, info() {} });
    const gate = new CheckGate({
      now: () => rig.state.now,
      accountId: () => 'acc',
      computerUseOn: () => true,
      hostModes: () => ['ask'],
      labelOf: (id) => id,
      devices: broken,
      log: { warn() {} },
    });
    expect(broken.broken).toBe(true);
    const challenge = gate.challenge('mac', answer());
    expect(
      why(
        await gate.verify('mac', answer(), {
          id: challenge.id,
          kind: 'p256',
          signature: device.sign(challenge.message),
        }),
      ),
    ).toBe('check_unreadable');
    expect(why(await gate.verify('mac', answer(), undefined))).toBe('check_unreadable');
    expect(readFileSync(rig.file, 'utf8')).toBe('{ not json');
  });
});

describe('asking to be allowed', () => {
  const join = (
    rig: ReturnType<typeof build>,
    device: SoftDevice,
    surfaceId: string,
    label = 'Laptop',
  ) => {
    const subject: Subject = { for: 'join', value: { label } };
    return rig.gate.join(surfaceId, label, signed(rig, device, surfaceId, subject, true));
  };

  it('is refused before anyone is set up, since the device would just set itself up', async () => {
    const rig = build();
    expect(await join(rig, p256Device(), 'laptop')).toMatchObject({ error: 'check_failed' });
  });

  it('proves the device holds the key it names', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    const device = ed25519Device();
    expect(await join(rig, device, 'laptop')).toEqual({
      kind: 'ed25519',
      publicKey: device.publicKey,
    });
    const subject: Subject = { for: 'join', value: { label: 'Laptop' } };
    const forged = {
      ...signed(rig, ed25519Device(), 'laptop', subject, true),
      publicKey: device.publicKey,
    };
    expect(await rig.gate.join('laptop', 'Laptop', forged)).toMatchObject({
      error: 'check_failed',
    });
  });

  it('is signed for the label it is shown with', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    const device = p256Device();
    const proof = signed(rig, device, 'laptop', { for: 'join', value: { label: 'Laptop' } }, true);
    expect(await rig.gate.join('laptop', 'Mac of the CEO', proof)).toMatchObject({
      error: 'check_failed',
    });
  });

  it('is refused from a device that is set up already', async () => {
    const rig = build();
    const device = p256Device();
    await rig.gate.verify('mac', answer(), signed(rig, device, 'mac', answer(), true));
    expect(await join(rig, p256Device(), 'mac')).toMatchObject({ error: 'check_failed' });
  });
});

describe('a passkey', () => {
  const challengeOf = (rig: ReturnType<typeof build>, surfaceId: string, subject = answer()) => {
    const c = rig.gate.challenge(surfaceId, subject);
    return { id: c.id, challenge: c.webauthn.challenge };
  };
  const register = async (rig: ReturnType<typeof build>, key = passkey(), surfaceId = 'web') => {
    const { id, challenge } = challengeOf(rig, surfaceId);
    return rig.gate.verify(surfaceId, answer(), {
      id,
      kind: 'webauthn',
      registration: key.create(challenge),
    });
  };
  const assert = (
    rig: ReturnType<typeof build>,
    key: ReturnType<typeof passkey>,
    opts: Parameters<ReturnType<typeof passkey>['get']>[1] = {},
    subject = answer(),
    surfaceId = 'web',
  ) => {
    const { id, challenge } = challengeOf(rig, surfaceId, subject);
    return rig.gate.verify(surfaceId, subject, {
      id,
      kind: 'webauthn',
      assertion: key.get(challenge, opts),
    });
  };

  it('is set up by its registration and keeps the address it was made at', async () => {
    const rig = build();
    const key = passkey('patch.example');
    expect(await register(rig, key)).toBe('ok');
    expect(rig.devices.get('web')).toMatchObject({
      kind: 'webauthn',
      rpId: 'patch.example',
      counter: 0,
    });
  });

  it('passes with a counter that is always 0, again and again', async () => {
    const rig = build();
    const key = passkey();
    await register(rig, key);
    expect(await assert(rig, key)).toBe('ok');
    expect(await assert(rig, key)).toBe('ok');
    expect(rig.devices.get('web')).toMatchObject({ counter: 0 });
  });

  it('keeps a counter that counts, and refuses one that goes back or stands still', async () => {
    const rig = build();
    const key = passkey();
    await register(rig, key);
    expect(await assert(rig, key, { counter: 5 })).toBe('ok');
    expect(rig.devices.get('web')).toMatchObject({ counter: 5 });
    expect(why(await assert(rig, key, { counter: 5 }))).toBe('check_failed');
    expect(why(await assert(rig, key, { counter: 3 }))).toBe('check_failed');
    expect(await assert(rig, key, { counter: 6 })).toBe('ok');
  });

  it('is refused without user verification, on another address, and for another message', async () => {
    const rig = build();
    const key = passkey('patch.example');
    await register(rig, key);
    expect(why(await assert(rig, key, { flags: 0x01 }))).toBe('check_failed');
    expect(why(await assert(rig, key, { origin: 'https://evil.example' }))).toBe('check_failed');
    expect(why(await assert(rig, key, { origin: 'https://patch.example.evil.test' }))).toBe(
      'check_failed',
    );
    const { id } = challengeOf(rig, 'web');
    const other = rig.gate.challenge('web', answer('approve', 'another'));
    expect(
      why(
        await rig.gate.verify('web', answer(), {
          id,
          kind: 'webauthn',
          assertion: key.get(other.webauthn.challenge),
        }),
      ),
    ).toBe('check_failed');
    expect(await assert(rig, key)).toBe('ok');
  });

  it('is refused at registration without user verification', async () => {
    const rig = build();
    const key = passkey();
    const { id, challenge } = challengeOf(rig, 'web');
    expect(
      why(
        await rig.gate.verify('web', answer(), {
          id,
          kind: 'webauthn',
          registration: key.create(challenge, { flags: 0x41 }),
        }),
      ),
    ).toBe('check_failed');
    expect(rig.devices.setUp).toBe(false);
  });

  it('works at localhost, shared by every server a computer loads through a relay, without one server taking another’s', async () => {
    const mine = build('acc-mine');
    const yours = build('acc-yours');
    const both = passkey('localhost', 'http://localhost:51234');
    const yourKey = passkey('localhost', 'http://localhost:60000');
    await register(mine, both);
    await register(yours, yourKey);
    expect(await assert(mine, both)).toBe('ok');
    expect(why(await assert(yours, both))).toBe('check_failed');
    expect(await assert(yours, yourKey)).toBe('ok');
  });

  it('is not a passkey that sets up when another way already has', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    expect(why(await register(rig, passkey(), 'web'))).toBe('check_unknown_device');
  });

  it('is refused when the device checks with a key, not a passkey', async () => {
    const rig = build();
    await rig.gate.verify('mac', answer(), signed(rig, p256Device(), 'mac', answer(), true));
    expect(why(await assert(rig, passkey(), {}, answer(), 'mac'))).toBe('check_failed');
  });
});
