// Settings → Hosts → Keep running (spec/05 § Keep running): the two choices on a
// desktop app that runs Patch itself. There is no in-app stop for the server.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { KeepRunningGroup } from '../routes/settings/KeepRunningGroup.js';

const state = {
  openAtLogin: true,
  keepAwake: true,
  holdingAwake: false,
  canOpenAtLogin: true,
  chosen: true,
};

afterEach(() => {
  cleanup();
  delete (window as unknown as { patch?: unknown }).patch;
});

describe('KeepRunningGroup', () => {
  it('offers the two choices and nothing to stop the server', async () => {
    (window as unknown as { patch?: unknown }).patch = {
      keepRunning: { get: async () => state, set: async () => state },
    };
    render(<KeepRunningGroup />);
    expect(await screen.findByTestId('keep-running-login')).toBeTruthy();
    expect(screen.getByTestId('keep-running-awake')).toBeTruthy();
    expect(screen.queryByTestId('keep-running-server-off')).toBeNull();
  });
});
