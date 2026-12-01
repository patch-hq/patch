import { describe, expect, it } from 'vitest';
import { welcomeSlots } from '../routes/WelcomeRoute.js';

describe('welcomeSlots', () => {
  it('lists the app steps in order, with the ones this computer can have', () => {
    expect(welcomeSlots({ local: false, canAskNotifications: false })).toEqual([
      'providers',
      'permissions',
      'model',
      'phone',
    ]);
    expect(welcomeSlots({ local: true, canAskNotifications: true })).toEqual([
      'machines',
      'providers',
      'permissions',
      'model',
      'notifications',
      'keep-running',
      'phone',
    ]);
  });
});
