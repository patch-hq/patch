// Items 2 / 9 / 20 — connection + daemon-presence state model (spec/12
// § Surface connection state model, § Daemon-offline UX; spec/15 § Offline /
// error states). The two failure modes (WS-down vs daemon-down) are tracked
// separately and must never collapse into one indicator, and the app must
// never show an offline/reconnecting treatment before it has ever connected.

import { hostLinkState, usePresenceStore } from '@patch/client';
import { describe, it, expect } from 'vitest';
import { hostControlsDisabled, hostControlDisabledReason } from '../src/lib/connection';

describe('presenceStore defaults', () => {
  it("initialises connection to 'connecting', not 'offline'", () => {
    expect(usePresenceStore.getState().connection).toBe('connecting');
  });

  it("host presence defaults to 'unknown', not offline", () => {
    expect(hostLinkState(usePresenceStore.getState())).toBe('unknown');
  });
});

describe('daemon-dependent controls disable with an attributed reason', () => {
  it('enabled only when WS connected AND host online', () => {
    expect(hostControlsDisabled('connected', 'online')).toBe(false);
    expect(hostControlsDisabled('connected', 'offline')).toBe(true);
    expect(hostControlsDisabled('reconnecting', 'online')).toBe(true);
    expect(hostControlsDisabled('connecting', 'unknown')).toBe(true);
  });

  it('names the host as the reason when the WS is up but the host is down', () => {
    const reason = hostControlDisabledReason('connected', 'offline');
    expect(reason).not.toBeNull();
    expect(reason!.toLowerCase()).toContain('host');
  });

  it('names the connection as the reason when the WS itself is down', () => {
    expect(hostControlDisabledReason('reconnecting', 'online')).toBe('Needs a connection');
    expect(hostControlDisabledReason('offline', 'online')).toBe('Needs a connection');
  });

  it('returns null (enabled, no reason) when connected + host online', () => {
    expect(hostControlDisabledReason('connected', 'online')).toBeNull();
  });

  it('names "Connecting…" while the WS itself is still in its initial connect', () => {
    expect(hostControlDisabledReason('connecting', 'unknown')).toBe('Connecting…');
  });

  it('names the host as "connecting" when the WS is up but host presence is not yet known', () => {
    expect(hostControlDisabledReason('connected', 'unknown')).toBe('Connecting to host…');
  });

  it('names the refused credential when the link is unauthenticated, whatever the host says', () => {
    for (const daemon of ['unknown', 'online', 'offline'] as const) {
      const reason = hostControlDisabledReason('unauthenticated', daemon);
      expect(reason, daemon).toMatch(/link|sign|credential|paired/i);
    }
  });

  it('gives a reason exactly when the controls are disabled', () => {
    for (const conn of [
      'connecting',
      'connected',
      'reconnecting',
      'offline',
      'unauthenticated',
    ] as const)
      for (const daemon of ['unknown', 'online', 'offline'] as const)
        expect(hostControlDisabledReason(conn, daemon) !== null, `${conn}/${daemon}`).toBe(
          hostControlsDisabled(conn, daemon),
        );
  });
});
