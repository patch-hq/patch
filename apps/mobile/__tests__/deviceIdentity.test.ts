import { describe, expect, it } from 'vitest';
import { deviceIdentity } from '../src/lib/deviceIdentity';

describe('deviceIdentity', () => {
  it('is the phone’s app-scoped id and its own name', () => {
    expect(deviceIdentity()).toEqual({
      deviceId: 'android-app-scoped-id',
      deviceName: 'Fairphone 4',
    });
  });
});
