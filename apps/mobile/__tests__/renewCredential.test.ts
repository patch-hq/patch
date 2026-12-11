// Renewing an expired credential (src/lib/renewCredential.ts, spec/10 §
// Renewal): the phone signs the proof with its device key, keeps the new
// credential, and reads a 403 as final and anything else as "try again".

import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as ed from '@noble/ed25519';
import { renewalProofMessage } from '@patch/wire';
import { clearCredential, loadCredential, saveCredential, store } from '../src/lib/credential';
import { base64UrlToBytes, getOrCreateDeviceKeypair } from '../src/lib/deviceKey';
import { renewCredential } from '../src/lib/renewCredential';

const server = vi.hoisted(() => ({
  answer: null as null | ((body: { credential: string; at: number; signature: string }) => unknown),
}));
vi.mock('../src/api/rest', async (orig) => {
  const real = await orig<typeof import('../src/api/rest')>();
  return {
    ...real,
    api: {
      renewCredential: async (body: { credential: string; at: number; signature: string }) =>
        server.answer!(body),
    },
  };
});

const NOW = 1_800_000_000_000;

beforeEach(() => {
  clearCredential();
  store().remove('patch.devicePrivateKey.v1');
});

describe('renewCredential', () => {
  it('proves the device key and keeps the new credential', async () => {
    const { publicKey } = getOrCreateDeviceKeypair();
    saveCredential('old.jwt.sig');
    let seen: { credential: string; at: number; signature: string } | null = null;
    server.answer = (body) => {
      seen = body;
      return { credential: 'new.jwt.sig' };
    };
    expect(await renewCredential(() => NOW)).toEqual({ kind: 'renewed' });
    expect(loadCredential()).toBe('new.jwt.sig');
    const body = seen!;
    expect(body.credential).toBe('old.jwt.sig');
    expect(body.at).toBe(NOW / 1000);
    const signed = ed.verify(
      base64UrlToBytes(body.signature),
      new TextEncoder().encode(renewalProofMessage('old.jwt.sig', NOW / 1000)),
      base64UrlToBytes(publicKey),
    );
    expect(signed).toBe(true);
  });

  it('reads a 403 as final and keeps nothing new', async () => {
    const { ApiError } = await import('../src/api/rest');
    getOrCreateDeviceKeypair();
    saveCredential('old.jwt.sig');
    server.answer = () => {
      throw new ApiError(403, 'revoked', { error: 'revoked' });
    };
    expect(await renewCredential(() => NOW)).toEqual({ kind: 'refused', reason: 'revoked' });
    expect(loadCredential()).toBe('old.jwt.sig');
  });

  it('reads a 404 (a server from before renewal) as final', async () => {
    const { ApiError } = await import('../src/api/rest');
    getOrCreateDeviceKeypair();
    saveCredential('old.jwt.sig');
    server.answer = () => {
      throw new ApiError(404, 'Not Found', null);
    };
    expect((await renewCredential(() => NOW)).kind).toBe('refused');
  });

  it('reads no answer or a server failure as "try again"', async () => {
    const { ApiError } = await import('../src/api/rest');
    getOrCreateDeviceKeypair();
    saveCredential('old.jwt.sig');
    server.answer = () => {
      throw new TypeError('Network request failed');
    };
    expect(await renewCredential(() => NOW)).toEqual({
      kind: 'failed',
      reason: 'Network request failed',
    });
    server.answer = () => {
      throw new ApiError(500, 'internal', null);
    };
    expect((await renewCredential(() => NOW)).kind).toBe('failed');
    expect(loadCredential()).toBe('old.jwt.sig');
  });

  it('cannot renew without a device key', async () => {
    saveCredential('old.jwt.sig');
    server.answer = () => ({ credential: 'never' });
    expect((await renewCredential(() => NOW)).kind).toBe('refused');
  });
});
