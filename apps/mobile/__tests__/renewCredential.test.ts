// Renewing an expired credential (src/lib/renewCredential.ts, spec/10 §
// Renewal): the phone signs the proof with its device key, keeps the new
// credential, and reads a 403 as final and anything else as "try again".

import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as ed from '@noble/ed25519';
import { deviceKeyProofMessage, RENEWAL_PROTOCOL, renewalProofMessage } from '@patch/wire';
import { clearCredential, loadCredential, saveCredential, store } from '../src/lib/credential';
import { base64UrlToBytes, getOrCreateDeviceKeypair } from '../src/lib/deviceKey';
import { ensureDeviceKey, renewCredential } from '../src/lib/renewCredential';

const server = vi.hoisted(() => ({
  answer: null as null | ((body: { credential: string; at: number; signature: string }) => unknown),
  bind: null as null | ((body: { publicKey: string; at: number; signature: string }) => unknown),
}));
vi.mock('../src/api/rest', async (orig) => {
  const real = await orig<typeof import('../src/api/rest')>();
  return {
    ...real,
    api: {
      renewCredential: async (body: { credential: string; at: number; signature: string }) =>
        server.answer!(body),
      registerDeviceKey: async (body: { publicKey: string; at: number; signature: string }) =>
        server.bind!(body),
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

  // A server too old to renew is known from auth.expired before asking, so a
  // 404 here is a fault: said, and tried again, never a sign-out.
  it('reads a 404 as a failure to try again, not a sign-out', async () => {
    const { ApiError } = await import('../src/api/rest');
    getOrCreateDeviceKeypair();
    saveCredential('old.jwt.sig');
    server.answer = () => {
      throw new ApiError(404, 'Not Found', null);
    };
    expect((await renewCredential(() => NOW)).kind).toBe('failed');
    expect(loadCredential()).toBe('old.jwt.sig');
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

/** A credential whose payload carries `claims`; the signature is never read on the phone. */
function jwt(claims: object): string {
  const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'EdDSA' })}.${b64({ surface_id: 'phone-1', ...claims })}.sig`;
}

// An account's first phone and a phone paired by a credential link hold a
// credential with no device key. It binds its key on a connection to a server
// that can, so it renews when the credential runs out instead of pairing again.
describe('ensureDeviceKey', () => {
  it("binds a keyless credential to this phone's key and keeps the bound one", async () => {
    const { publicKey } = getOrCreateDeviceKeypair();
    const keyless = jwt({});
    saveCredential(keyless);
    let seen: { publicKey: string; at: number; signature: string } | null = null;
    server.bind = (body) => {
      seen = body;
      return { credential: 'bound.jwt.sig' };
    };
    expect(await ensureDeviceKey(RENEWAL_PROTOCOL, () => NOW)).toBe(true);
    expect(loadCredential()).toBe('bound.jwt.sig');
    const body = seen!;
    expect(body.publicKey).toBe(publicKey);
    expect(
      ed.verify(
        base64UrlToBytes(body.signature),
        new TextEncoder().encode(deviceKeyProofMessage(keyless, publicKey, NOW / 1000)),
        base64UrlToBytes(publicKey),
      ),
    ).toBe(true);
  });

  it("leaves a credential already bound to this phone's key alone", async () => {
    const { publicKey } = getOrCreateDeviceKeypair();
    saveCredential(jwt({ surface_pubkey: publicKey }));
    server.bind = () => {
      throw new Error('should not be asked');
    };
    expect(await ensureDeviceKey(RENEWAL_PROTOCOL, () => NOW)).toBe(false);
  });

  it('does not ask a server too old to take a key', async () => {
    getOrCreateDeviceKeypair();
    saveCredential(jwt({}));
    server.bind = () => {
      throw new Error('should not be asked');
    };
    expect(await ensureDeviceKey(RENEWAL_PROTOCOL - 1, () => NOW)).toBe(false);
    expect(await ensureDeviceKey(undefined, () => NOW)).toBe(false);
  });

  it('keeps a credential that was replaced while the key was being bound', async () => {
    getOrCreateDeviceKeypair();
    saveCredential(jwt({}));
    server.bind = () => {
      saveCredential('renewed.jwt.sig');
      return { credential: 'bound.jwt.sig' };
    };
    await ensureDeviceKey(RENEWAL_PROTOCOL, () => NOW);
    expect(loadCredential()).toBe('renewed.jwt.sig');
  });

  it('says a failure rather than swallowing it', async () => {
    getOrCreateDeviceKeypair();
    saveCredential(jwt({}));
    server.bind = () => {
      throw new Error('server down');
    };
    await expect(ensureDeviceKey(RENEWAL_PROTOCOL, () => NOW)).rejects.toThrow('server down');
  });
});
