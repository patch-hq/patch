// Script that reads this page's storage must not come away with the device key, and a browser signed
// in before the key was sealed must go on renewing with the same one.

import { webcrypto } from 'node:crypto';
import * as ed from '@noble/ed25519';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { devicePublicKey, signWithDeviceKey } from '../lib/deviceKey.js';

const PLACE = 'patch.devicePrivateKey.v1';
const seed = Uint8Array.from({ length: 32 }, (_, i) => i);
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
const PUBLIC = b64(ed.getPublicKey(seed));

const verifies = (signature: string, publicKey: string): boolean =>
  ed.verify(
    Uint8Array.from(Buffer.from(signature, 'base64url')),
    Uint8Array.from(Buffer.from('proof')),
    Uint8Array.from(Buffer.from(publicKey, 'base64url')),
  );

/** Everything script on the page can read of the kept key. */
async function readable(): Promise<unknown[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('patch-device');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return new Promise((resolve) => {
    const all = db.transaction('keys').objectStore('keys').getAll();
    all.onsuccess = () => resolve(all.result);
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => vi.unstubAllGlobals());

describe('the device key', () => {
  it('of a browser signed in today moves out of reach and stays the same key', async () => {
    localStorage.setItem(PLACE, b64(seed));
    expect(await devicePublicKey()).toBe(PUBLIC);
    expect(verifies(await signWithDeviceKey('proof'), PUBLIC)).toBe(true);

    expect(JSON.stringify({ ...localStorage })).not.toContain(b64(seed));
    // Not empty: a desktop shell would carry an old sign-in over this one.
    expect(localStorage.getItem(PLACE)).toBe('indexeddb');
    const [key] = (await readable()) as { privateKey: CryptoKey }[];
    expect(key!.privateKey.extractable).toBe(false);
    await expect(webcrypto.subtle.exportKey('pkcs8', key!.privateKey)).rejects.toThrow();
  });

  it('keeps the seed when the moved key cannot be stored', async () => {
    localStorage.setItem(PLACE, b64(seed));
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('no storage');
      },
    });
    await expect(signWithDeviceKey('proof')).rejects.toThrow('no storage');
    expect(localStorage.getItem(PLACE)).toBe(b64(seed));
  });

  it('is one key for tabs that make it at once', async () => {
    const [a, b] = await Promise.all([devicePublicKey(), devicePublicKey()]);
    expect(a).toBe(b);
    expect(verifies(await signWithDeviceKey('proof'), a)).toBe(true);
  });

  it.each([
    ['on plain http', () => vi.stubGlobal('crypto', { getRandomValues: () => seed })],
    ['in a desktop shell that has yet to move to its own origin', () => vi.stubGlobal('patch', {})],
    [
      'in a browser without Ed25519',
      () =>
        vi
          .spyOn(webcrypto.subtle, 'importKey')
          .mockRejectedValue(new DOMException('', 'NotSupportedError')),
    ],
  ])('stays the seed %s', async (_where, arrange) => {
    localStorage.setItem(PLACE, b64(seed));
    arrange();
    expect(verifies(await signWithDeviceKey('proof'), PUBLIC)).toBe(true);
    expect(localStorage.getItem(PLACE)).toBe(b64(seed));
    vi.restoreAllMocks();
  });
});
