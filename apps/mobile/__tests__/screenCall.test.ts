// lib/screenCall.ts — a call held by the display page on a tablet used as a
// screen gets the call notification for its whole life, the notification's
// buttons reach the page, and the notification goes when the display does.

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

const KEY = 'key-of-this-display';
const report = (call: unknown, key: object = { key: KEY }): string =>
  JSON.stringify({ type: 'patch.screen.call', ...key, call });

let deps: ScreenCallDeps & {
  start: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  inject: ReturnType<typeof vi.fn>;
  fail: ReturnType<typeof vi.fn>;
  foot: ReturnType<typeof vi.fn>;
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
    fail: vi.fn(),
    foot: vi.fn(),
    onAction: (h) => {
      press = h;
      return () => {
        unsubscribed++;
        press = null;
      };
    },
  };
});

describe('the colour at the foot of the page', () => {
  const foot = (color: string | null, key = KEY): string =>
    JSON.stringify({ type: 'patch.screen.foot', key, color });

  it('is taken from the display page, and from no other page in the WebView', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage(foot('rgb(247, 242, 234)'));
    h.onMessage(foot(null));
    expect(deps.foot.mock.calls).toEqual([['rgb(247, 242, 234)'], [null]]);
    h.onMessage(foot('rgb(0, 0, 0)', 'another'));
    h.onMessage(foot('url(x)'));
    expect(deps.foot).toHaveBeenCalledTimes(2);
    expect(deps.fail).toHaveBeenCalledTimes(2);
  });
});

describe('a call on a screen', () => {
  it('puts up the call notification when the page starts a call, and updates it as the call changes', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage(report(null));
    expect(deps.start).not.toHaveBeenCalled();
    h.onMessage(report(CALL));
    expect(deps.start).toHaveBeenCalledWith('c1', {
      title: 'Manager',
      startedAt: 1000,
      mode: 'call',
      muted: false,
      paused: false,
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

  it('takes the notification down when the page’s call ends, and once only', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage(report(CALL));
    h.onMessage(report(null));
    expect(deps.stop).toHaveBeenCalledTimes(1);
    expect(unsubscribed).toBe(1);
    h.close();
    expect(deps.stop).toHaveBeenCalledTimes(1);
  });

  it('hands the notification’s buttons to the page; what Android does to the call is not the page’s', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage(report(CALL));
    press!('stop');
    expect(deps.inject).toHaveBeenLastCalledWith(
      'window.patchScreenCall && window.patchScreenCall("stop"); true;',
    );
    press!('mute');
    expect(deps.inject).toHaveBeenLastCalledWith(expect.stringContaining('"mute"'));
    deps.inject.mockClear();
    press!('hold');
    expect(deps.inject).not.toHaveBeenCalled();
  });

  it('the display going away with a call on it takes the notification down', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage(report(CALL));
    h.close();
    expect(deps.stop).toHaveBeenCalled();
  });

  it('drops a report that does not carry the key, and says so: any frame on the screen can send one', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage(report(CALL, {}));
    h.onMessage(report(CALL, { key: 'a-guess' }));
    expect(deps.fail).toHaveBeenCalledTimes(2);
    expect(deps.fail).toHaveBeenLastCalledWith(expect.stringContaining('key'));
    expect(deps.start).not.toHaveBeenCalled();
    h.onMessage(report(CALL));
    h.onMessage(report(null, { key: 'a-guess' }));
    expect(deps.stop).not.toHaveBeenCalled();
  });

  it('hands the key to the display page, and to no other page in the main frame', () => {
    const script = new ScreenCallHolder(deps, KEY).keyScript(
      'https://patch.example/app/screen.html',
    );
    const given = (origin: string, pathname: string): object => {
      const window = {};
      new Function('window', 'location', script)(window, { origin, pathname });
      return window;
    };
    expect(given('https://patch.example', '/app/screen.html')).toEqual({
      patchScreenCallKey: KEY,
      patchScreenFoot: true,
    });
    expect(given('https://evil.example', '/app/screen.html')).toEqual({});
    expect(given('https://patch.example', '/api/chats/c1/artifact/a1')).toEqual({});
  });

  it('says so when the page sends something it cannot read', () => {
    const h = new ScreenCallHolder(deps, KEY);
    h.onMessage('{oops');
    h.onMessage(JSON.stringify({ type: 'patch.screen.call', call: { chatId: '' } }));
    expect(deps.fail).toHaveBeenCalledTimes(2);
    expect(deps.start).not.toHaveBeenCalled();
  });
});
