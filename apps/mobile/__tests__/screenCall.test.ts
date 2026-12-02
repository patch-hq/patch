// lib/screenCall.ts — a call held by the display page on a tablet used as a
// screen gets the call notification for its whole life, the notification's
// buttons reach the page, and the display going away with a call on it ends
// the call rather than leaving it live with nothing showing it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ScreenCallHolder, type ScreenCallDeps } from '../src/lib/screenCall';
import type { VoiceServiceAction } from '../src/lib/voiceAudioService';

const CALL = {
  chatId: 'c1',
  title: 'Manager',
  startedAt: 1000,
  mode: 'call' as const,
  muted: false,
  paused: false,
  cost: null,
  line: null,
  sessionId: 'sess-1',
};

const report = (call: unknown): string => JSON.stringify({ type: 'patch.screen.call', call });

let deps: ScreenCallDeps & {
  start: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  inject: ReturnType<typeof vi.fn>;
  endSession: ReturnType<typeof vi.fn>;
  remember: ReturnType<typeof vi.fn>;
  forget: ReturnType<typeof vi.fn>;
  fail: ReturnType<typeof vi.fn>;
};
let press: ((a: VoiceServiceAction) => void) | null;
let unsubscribed: number;

beforeEach(() => {
  press = null;
  unsubscribed = 0;
  deps = {
    start: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    inject: vi.fn(),
    endSession: vi.fn(),
    remember: vi.fn(),
    forget: vi.fn(),
    fail: vi.fn(),
    onAction: (h) => {
      press = h;
      return () => {
        unsubscribed++;
        press = null;
      };
    },
  };
});

describe('a call on a screen', () => {
  it('puts up the call notification when the page starts a call, and updates it as the call changes', () => {
    const h = new ScreenCallHolder(deps);
    h.onMessage(report(null));
    expect(deps.start).not.toHaveBeenCalled();
    h.onMessage(report(CALL));
    expect(deps.start).toHaveBeenCalledWith('c1', {
      title: 'Manager',
      startedAt: 1000,
      mode: 'call',
      muted: false,
      paused: false,
      transientFocus: false,
      cost: null,
      line: null,
    });
    // Lost contact is said on the notification.
    h.onMessage(report({ ...CALL, line: 'Lost contact' }));
    expect(deps.update).toHaveBeenLastCalledWith(
      'c1',
      expect.objectContaining({ line: 'Lost contact' }),
    );
    // Paused stays on the notification, reading Paused.
    h.onMessage(report({ ...CALL, paused: true }));
    expect(deps.update).toHaveBeenLastCalledWith('c1', expect.objectContaining({ paused: true }));
    expect(deps.stop).not.toHaveBeenCalled();
  });

  it('takes the notification down when the page’s call ends, without ending it a second time', () => {
    const h = new ScreenCallHolder(deps);
    h.onMessage(report(CALL));
    h.onMessage(report(null));
    expect(deps.stop).toHaveBeenCalledTimes(1);
    expect(unsubscribed).toBe(1);
    h.close();
    expect(deps.endSession).not.toHaveBeenCalled();
  });

  it('hands the notification’s buttons to the page; headphone events are not the page’s', () => {
    const h = new ScreenCallHolder(deps);
    h.onMessage(report(CALL));
    press!('stop');
    expect(deps.inject).toHaveBeenLastCalledWith(
      'window.patchScreenCall && window.patchScreenCall("stop"); true;',
    );
    press!('mute');
    expect(deps.inject).toHaveBeenLastCalledWith(expect.stringContaining('"mute"'));
    deps.inject.mockClear();
    press!('headset_removed');
    expect(deps.inject).not.toHaveBeenCalled();
  });

  it('the display going away with a call on it ends the call through the server', () => {
    const h = new ScreenCallHolder(deps);
    h.onMessage(report(CALL));
    h.close();
    expect(deps.endSession).toHaveBeenCalledWith('c1', 'sess-1');
    expect(deps.stop).toHaveBeenCalled();
  });

  it('says so when the page sends something it cannot read', () => {
    const h = new ScreenCallHolder(deps);
    h.onMessage('{oops');
    h.onMessage(JSON.stringify({ type: 'patch.screen.call', call: { chatId: '' } }));
    expect(deps.fail).toHaveBeenCalledTimes(2);
    expect(deps.start).not.toHaveBeenCalled();
  });
});

describe('a display killed with a call on it', () => {
  it('records the call session so the next start can end it, and drops the record when the page ends the call', () => {
    const h = new ScreenCallHolder(deps);
    h.onMessage(report(CALL));
    expect(deps.remember).toHaveBeenCalledWith('c1', 'sess-1');
    h.onMessage(report(null));
    expect(deps.forget).toHaveBeenCalledWith('sess-1');
    expect(deps.endSession).not.toHaveBeenCalled();
  });
});
