// What a server's answer says about a surface's credential (credential-verdict.ts),
// per reason the server gives (packages/server/src/ws/hello.ts, ws/connection.ts,
// areas/connections.ts). Phone, web and desktop all read it here; only a
// refusal signs a surface out.

import { describe, it, expect, vi } from 'vitest';
import {
  AUTH_CLOSE_REASONS,
  cannotRenewDetail,
  signedOutReason,
  SESSION_EXPIRED,
  CLOSE_AUTH_FAILED,
  credentialDeviceKey,
  needsDeviceKey,
  RENEWAL_PROTOCOL,
  renewalRefused,
  sendRenewing,
  verdictOfClose,
  verdictOfFrame,
  WIRE_PROTOCOL_VERSION,
} from '../src/index.js';

function jwt(claims: object): string {
  const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'EdDSA' })}.${b64({ surface_id: 's', ...claims })}.sig`;
}

describe('verdictOfClose', () => {
  it('reads 4401 "credential expired" as expired', () => {
    expect(verdictOfClose(4401, 'credential expired')).toEqual({ kind: 'expired' });
  });

  it('reads 4401 "auth error" as a retry', () => {
    expect(verdictOfClose(4401, 'auth error')).toEqual({ kind: 'retry', reason: 'auth error' });
  });

  it.each([
    'revoked',
    'surface revoked',
    'surface merged into the same device',
    'invalid credential',
    'missing auth',
    'no account',
    'expected hello',
  ])('reads 4401 %j as a refusal, naming it', (reason) => {
    expect(verdictOfClose(4401, reason)).toEqual({ kind: 'refused', reason });
  });

  it('names a reasonless 4401 an invalid credential', () => {
    expect(verdictOfClose(4401, '')).toEqual({ kind: 'refused', reason: 'invalid credential' });
  });

  it('reads any other close as no verdict', () => {
    expect(verdictOfClose(1006, 'credential expired')).toBeNull();
    expect(verdictOfClose(4503, 'server restarting')).toBeNull();
    expect(verdictOfClose(undefined)).toBeNull();
  });

  it('matches the reasons the server sends', () => {
    expect(CLOSE_AUTH_FAILED).toBe(4401);
    expect(AUTH_CLOSE_REASONS).toEqual({ expired: 'credential expired', error: 'auth error' });
  });
});

describe('verdictOfFrame', () => {
  it('reads auth.ok as accepted', () => {
    expect(verdictOfFrame({ type: 'auth.ok' })).toEqual({ kind: 'accepted' });
  });

  it('reads auth.expired from a server that renews as expired', () => {
    expect(
      verdictOfFrame({
        type: 'auth.expired',
        reason: 'credential expired',
        protocol: RENEWAL_PROTOCOL,
      }),
    ).toEqual({ kind: 'expired' });
  });

  // A phone that updates before its server: the pairing stays, the server needs updating.
  it('reads auth.expired from a server too old to renew as that, never a refusal', () => {
    expect(
      verdictOfFrame({ type: 'auth.expired', reason: 'credential expired', protocol: 11 }),
    ).toEqual({ kind: 'server too old', protocol: 11 });
    expect(verdictOfFrame({ type: 'auth.expired', reason: 'credential expired' })).toEqual({
      kind: 'server too old',
      protocol: 0,
    });
  });

  it('reads auth.revoked as a refusal with its reason', () => {
    expect(verdictOfFrame({ type: 'auth.revoked', reason: 'surface revoked' })).toEqual({
      kind: 'refused',
      reason: 'surface revoked',
    });
  });

  it('reads anything else as no verdict', () => {
    expect(verdictOfFrame({ type: 'chat.state' })).toBeNull();
  });

  it('is spoken by this build', () => {
    expect(WIRE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(RENEWAL_PROTOCOL);
  });
});

describe('renewalRefused', () => {
  it('is final for 403 and 400 only', () => {
    expect(renewalRefused(403)).toBe(true);
    expect(renewalRefused(400)).toBe(true);
    for (const status of [404, 500, 502, undefined]) expect(renewalRefused(status)).toBe(false);
  });
});

describe('device key', () => {
  it('reads the key a credential is bound to', () => {
    expect(credentialDeviceKey(jwt({ surface_pubkey: 'k1' }))).toBe('k1');
    expect(credentialDeviceKey(jwt({}))).toBeNull();
    expect(credentialDeviceKey('not a jwt')).toBeNull();
  });

  it('is needed when the credential has no key, or one this device does not hold', () => {
    expect(needsDeviceKey(jwt({}), 'mine', RENEWAL_PROTOCOL)).toBe(true);
    expect(needsDeviceKey(jwt({ surface_pubkey: 'theirs' }), 'mine', RENEWAL_PROTOCOL)).toBe(true);
    expect(needsDeviceKey(jwt({ surface_pubkey: 'mine' }), 'mine', RENEWAL_PROTOCOL)).toBe(false);
  });

  it('is never asked of a server too old to take it', () => {
    expect(needsDeviceKey(jwt({}), 'mine', RENEWAL_PROTOCOL - 1)).toBe(false);
    expect(needsDeviceKey(jwt({}), 'mine', undefined)).toBe(false);
  });
});

describe('cannotRenewDetail', () => {
  it('says plainly that the server needs updating and the device stays signed in', () => {
    expect(cannotRenewDetail('phone')).toBe(
      "This server is too old to renew this phone's sign-in. Update the Patch server; the phone stays signed in and reconnects once it has.",
    );
  });
  it('leaves protocol numbers to the log', () => {
    expect(cannotRenewDetail('device')).not.toMatch(/protocol|\d/);
  });
});

describe('signedOutReason', () => {
  it('names the device in the reasons that are about it', () => {
    expect(signedOutReason('surface revoked', 'phone')).toBe(
      'This phone was removed from your linked devices.',
    );
    expect(signedOutReason('revoked', 'device')).toBe(
      'This device was removed from your linked devices.',
    );
    expect(signedOutReason('surface merged into the same device', 'device')).toBe(
      'This device was linked again, which replaced this sign-in.',
    );
  });
  it('says an expired credential that could not be renewed, and never the raw code', () => {
    expect(signedOutReason(SESSION_EXPIRED, 'device')).toBe(
      'Its sign-in ran out and could not be renewed.',
    );
    expect(signedOutReason('something new', 'device')).toBe('Patch refused its sign-in.');
  });
  it('says nothing for a device that was never linked', () => {
    expect(signedOutReason('this device is not linked yet', 'phone')).toBeNull();
  });
});

describe('sendRenewing', () => {
  const expired = new Error('credential expired');

  function setup(sendFn: (stored: { value: string }) => Promise<string>) {
    const stored = { value: 'old' };
    const renew = vi.fn(async () => {
      stored.value = 'fresh';
      return { kind: 'renewed' } as const;
    });
    const run = () =>
      sendRenewing({
        loadCredential: () => stored.value,
        send: () => sendFn(stored),
        isExpired: (e) => e === expired,
        renew,
      });
    return { stored, renew, run };
  }

  it('renews once and retries when the call still holds the stored credential', async () => {
    const { renew, run } = setup(async (s) => {
      if (s.value === 'old') throw expired;
      return 'ok';
    });
    expect(await run()).toBe('ok');
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('retries without renewing when a renewal finished while the call was in flight', async () => {
    let answer!: () => void;
    const { stored, renew, run } = setup(
      (s) =>
        new Promise<string>((resolve, reject) => {
          if (s.value === 'fresh') return resolve('ok');
          answer = () => reject(expired);
        }),
    );
    const call = run();
    stored.value = 'fresh';
    answer();
    expect(await call).toBe('ok');
    expect(renew).not.toHaveBeenCalled();
  });

  it('throws the expired error and reports a renewal that did not happen', async () => {
    const failed = vi.fn();
    const outcome = { kind: 'failed', reason: 'offline' } as const;
    await expect(
      sendRenewing({
        loadCredential: () => 'old',
        send: async () => {
          throw expired;
        },
        isExpired: (e) => e === expired,
        renew: async () => outcome,
        renewalFailed: failed,
      }),
    ).rejects.toBe(expired);
    expect(failed).toHaveBeenCalledWith(outcome);
  });

  it('passes other errors through untouched', async () => {
    const other = new Error('boom');
    const renew = vi.fn();
    await expect(
      sendRenewing({
        loadCredential: () => 'old',
        send: async () => {
          throw other;
        },
        isExpired: (e) => e === expired,
        renew,
      }),
    ).rejects.toBe(other);
    expect(renew).not.toHaveBeenCalled();
  });
});
