import { describe, expect, it } from 'vitest';
import { welcomeSlots } from '../routes/WelcomeRoute.js';

describe('welcomeSlots', () => {
  it('lists the app steps in order, with the ones this computer can have', () => {
    expect(welcomeSlots({ local: false, runsHost: false, canAskNotifications: false })).toEqual([
      'providers',
      'permissions',
      'model',
      'phone',
    ]);
    expect(welcomeSlots({ local: true, runsHost: true, canAskNotifications: true })).toEqual([
      'machines',
      'providers',
      'permissions',
      'model',
      'notifications',
      'keep-running',
      'phone',
    ]);
  });

  it('a computer that joined an existing Patch runs a host too: keep-running, no machines step', () => {
    expect(welcomeSlots({ local: false, runsHost: true, canAskNotifications: true })).toEqual([
      'providers',
      'permissions',
      'model',
      'notifications',
      'keep-running',
      'phone',
    ]);
  });
});
