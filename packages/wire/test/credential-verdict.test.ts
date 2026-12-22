// What a server's answer says about a surface's credential (credential-verdict.ts),
// per reason the server gives (packages/server/src/ws/hello.ts, ws/connection.ts,
// areas/connections.ts). Phone, web and desktop all read it here; only a
// refusal signs a surface out.

import { describe, it, expect, vi } from 'vitest';
import {
  AUTH_CLOSE_REASONS,
  signedOutTitle,
  SESSION_EXPIRED,
  CLOSE_AUTH_FAILED,
  credentialDeviceKey,
  needsDeviceKey,
  renewalRefused,
  sendRenewing,
  verdictOfClose,
  verdictOfFrame,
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

  it('reads auth.expired as expired', () => {
    expect(verdictOfFrame({ type: 'auth.expired', reason: 'credential expired' })).toEqual({
      kind: 'expired',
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
    expect(needsDeviceKey(jwt({}), 'mine')).toBe(true);
    expect(needsDeviceKey(jwt({ surface_pubkey: 'theirs' }), 'mine')).toBe(true);
    expect(needsDeviceKey(jwt({ surface_pubkey: 'mine' }), 'mine')).toBe(false);
  });
});

describe('signedOutTitle', () => {
  it('names each reason in a short title, not a sentence', () => {
    expect(signedOutTitle('surface revoked', 'phone')).toBe('This phone was removed');
    expect(signedOutTitle('revoked', 'device')).toBe('This device was removed');
    expect(signedOutTitle('surface merged into the same device', 'device')).toBe(
      'Replaced by a newer sign-in',
    );
    expect(signedOutTitle(SESSION_EXPIRED, 'device')).toBe('Sign-in expired');
    expect(signedOutTitle('no account', 'device')).toBe('Patch was reset');
    expect(signedOutTitle('invalid credential', 'device')).toBe('Sign-in not recognised');
    expect(signedOutTitle('something new', 'device')).toBe('Signed out');
  });

  it('says nothing for a device that was never signed in', () => {
    expect(signedOutTitle('this device is not linked yet', 'phone')).toBeNull();
  });

  it('never ends a title with a full stop', () => {
    for (const r of [
      'revoked',
      'surface merged into the same device',
      SESSION_EXPIRED,
      'no account',
      'invalid credential',
      'x',
    ])
      expect(signedOutTitle(r, 'device')).not.toMatch(/\.$/);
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
