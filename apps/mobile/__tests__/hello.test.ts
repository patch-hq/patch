// What a hello's answer means (src/lib/hello.ts), per reason the server gives
// (packages/server/src/ws/hello.ts, ws/connection.ts, areas/connections.ts).
// Only a refusal signs the phone out.

import { describe, it, expect } from 'vitest';
import { AUTH_CLOSE_REASONS, CLOSE_AUTH_FAILED } from '@patch/wire';
import { verdictOfClose, verdictOfFrame } from '../src/lib/hello';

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
