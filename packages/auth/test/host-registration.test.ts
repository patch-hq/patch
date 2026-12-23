import { describe, expect, it } from 'vitest';
import { generateUserKeypair, signHostRegistration, verifyHostRegistration } from '../src/index.js';

describe('a host registration proof', () => {
  const key = generateUserKeypair(() => new Uint8Array(32).fill(1));
  const registration = { nonce: 'n', hostId: 'h', label: 'l', publicKey: key.publicKey };
  const signature = signHostRegistration(registration, key.privateKey);

  it('is accepted for exactly what the host signed', () => {
    expect(verifyHostRegistration(registration, signature)).toBe(true);
  });

  it.each(['nonce', 'hostId', 'label'] as const)('is refused when %s is changed', (field) => {
    expect(verifyHostRegistration({ ...registration, [field]: 'other' }, signature)).toBe(false);
  });

  it('is refused for another key, and when it is not a signature at all', () => {
    const other = generateUserKeypair(() => new Uint8Array(32).fill(2)).publicKey;
    expect(verifyHostRegistration({ ...registration, publicKey: other }, signature)).toBe(false);
    expect(verifyHostRegistration(registration, 'x')).toBe(false);
  });
});
