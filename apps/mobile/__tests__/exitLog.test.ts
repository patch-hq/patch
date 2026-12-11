// lib/exitLog.ts — an exit is found on the next launch from a session marker.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { updates } = vi.hoisted(() => ({ updates: { updateId: 'u1' as string | null } }));
vi.mock('expo-updates', () => ({
  get updateId() {
    return updates.updateId;
  },
}));

import { store } from '../src/lib/credential';
import {
  beginSession,
  clearExitLog,
  exitLogText,
  noteCrashed,
  noteInstallAborted,
  noteInstallStarting,
  noteIntentionalRestart,
  readExitLog,
  runningSince,
  setTelemetryEnabled,
  telemetryEnabled,
} from '../src/lib/exitLog';

beforeEach(() => {
  store().remove('patch.exitSession.v1');
  store().remove('patch.shareCrashReports.v1');
  clearExitLog();
  updates.updateId = 'u1';
});

describe('beginSession', () => {
  it('logs nothing on the first ever launch', () => {
    expect(beginSession().unexplained).toBe(false);
    expect(readExitLog()).toEqual([]);
  });

  it('flags a run that stopped while open with no crash', () => {
    beginSession(1_000, false, 'active');
    const found = beginSession(61_000);
    expect(found.unexplained).toBe(true);
    expect(readExitLog().map((e) => e.kind)).toEqual(['unexpected-exit']);
  });

  it('logs, but does not flag, a run Android says was stopped on purpose', () => {
    beginSession(1_000, false, 'active');
    const found = beginSession(61_000, false, 'active', 'force stop');
    expect(found.unexplained).toBe(false);
    expect(readExitLog().map((e) => e.kind)).toEqual(['stopped']);
    expect(readExitLog()[0]?.detail).toContain('by force stop');
  });

  it('does not flag a run that was started in the background and then reclaimed', () => {
    beginSession(1_000, false, 'background');
    expect(beginSession(61_000).unexplained).toBe(false);
    expect(readExitLog()).toEqual([]);
  });

  it('does not flag a run that crashed or was restarted on purpose', () => {
    beginSession();
    noteCrashed();
    expect(beginSession().unexplained).toBe(false);
    noteIntentionalRestart();
    expect(beginSession().unexplained).toBe(false);
    expect(readExitLog().map((e) => e.kind)).toEqual(['restart']);
  });

  it('does not flag a run replaced by an APK install, but does if the install was abandoned', () => {
    beginSession();
    noteInstallStarting();
    expect(beginSession().unexplained).toBe(false);
    noteInstallStarting();
    noteInstallAborted();
    expect(beginSession().unexplained).toBe(true);
  });

  it('does not flag a run whose native crash was found', () => {
    beginSession(1_000);
    expect(beginSession(61_000, true).unexplained).toBe(false);
    expect(readExitLog()).toEqual([]);
  });

  it('records an update applied between runs without calling the exit unexpected', () => {
    beginSession();
    updates.updateId = 'u2';
    const found = beginSession();
    expect(found.unexplained).toBe(false);
    expect(readExitLog().map((e) => e.kind)).toEqual(['updated']);
  });

  it('keeps when the running build first launched until an update replaces it', () => {
    beginSession(1000);
    beginSession(2000);
    expect(runningSince()).toBe(1000);
    updates.updateId = 'u2';
    beginSession(3000);
    expect(runningSince()).toBe(3000);
  });
});

describe('sharing', () => {
  it('is off until the user turns it on', () => {
    expect(telemetryEnabled()).toBe(false);
    setTelemetryEnabled(true);
    expect(telemetryEnabled()).toBe(true);
  });
});

describe('log', () => {
  it('resets visibly when unreadable and renders as text', () => {
    store().set('patch.exitLog.v1', '{nope');
    expect(readExitLog()[0]?.detail).toContain('unreadable');
    expect(exitLogText()).toContain('closed');
  });
});
