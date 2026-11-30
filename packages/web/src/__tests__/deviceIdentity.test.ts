import { afterEach, describe, expect, it } from 'vitest';
import { deviceIdentity, ShellTooOldError } from '../lib/deviceIdentity.js';

afterEach(() => {
  delete (window as unknown as { patch?: unknown }).patch;
});

describe('deviceIdentity', () => {
  it('in a browser is its stored id and a name made from the browser', () => {
    const id = deviceIdentity();
    expect(id.deviceId).not.toBe('');
    expect(id.deviceName).not.toBe('');
    expect(deviceIdentity().deviceId).toBe(id.deviceId);
  });

  it("in the desktop app is the computer's own id and name", () => {
    (window as unknown as { patch: unknown }).patch = {
      deviceIdentity: { deviceId: 'machine-hash', deviceName: 'Studio Mac' },
    };
    expect(deviceIdentity()).toEqual({ deviceId: 'machine-hash', deviceName: 'Studio Mac' });
  });

  it('fails loudly when the desktop app could not give one', () => {
    (window as unknown as { patch: unknown }).patch = {
      deviceIdentity: { error: 'no machine id' },
    };
    expect(() => deviceIdentity()).toThrow(/no machine id/);
  });

  it('a desktop shell that cannot state an identity is too old', () => {
    (window as unknown as { patch: unknown }).patch = {};
    expect(() => deviceIdentity()).toThrow(ShellTooOldError);
  });
});
