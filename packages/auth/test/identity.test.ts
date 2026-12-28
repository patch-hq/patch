import { describe, it, expect } from 'vitest';
import { generateUserKeypair, loadUserIdentity, getAccountId } from '../src/index.js';

describe('user identity', () => {
  it('is deterministic given fixed entropy', () => {
    const fixed = new Uint8Array(32).fill(7);
    const a = generateUserKeypair(() => fixed);
    const b = generateUserKeypair(() => fixed);
    expect(a).toEqual(b);
  });

  it('publicKey is deterministic from privateKey', () => {
    const fixed = new Uint8Array(32).fill(11);
    const a = generateUserKeypair(() => fixed);
    const b = loadUserIdentity(a.privateKey);
    expect(b.publicKey).toBe(a.publicKey);
  });

  it('getAccountId returns the public key verbatim', () => {
    const kp = generateUserKeypair();
    expect(getAccountId(kp.publicKey)).toBe(kp.publicKey);
  });

  it('loadUserIdentity rejects wrong-length seed', () => {
    expect(() => loadUserIdentity('AAAA')).toThrow(/32-byte/);
  });
});
