// screen/appCall.ts — inside the Patch app, the display page tells the app
// about its call (so the app's call notification shows it) and takes the
// notification's presses. In a browser nothing is sent.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ScreenCallReport } from '@patch/wire/screen-call';
import { reportCallToApp, reportFootToApp, screenCallOf } from '../screen/appCall.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useChatStore } from '@patch/client';
import { clearCalls, seedCall } from './helpers/calls.js';

vi.mock('../lib/voiceController.js', () => ({
  endVoiceCall: vi.fn(() => clearCalls()),
  toggleCallMute: vi.fn(),
  setCallMode: vi.fn(),
  resumeVoiceCall: vi.fn(async () => undefined),
}));

const sent: unknown[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  sent.length = 0;
  useVoiceStore.setState({ call: null, session: null });
  useChatStore.setState({ chats: {} });
});
afterEach(() => stop());

describe('the display page’s call, told to the app', () => {
  it('reports no call, then the call, then its end; each a valid report', () => {
    stop = reportCallToApp({ postMessage: (m) => sent.push(JSON.parse(m)) });
    seedCall('c1');
    clearCalls();
    expect(sent.map((m) => ScreenCallReport.parse(m).call?.chatId ?? null)).toEqual([
      null,
      'c1',
      null,
    ]);
    expect((sent[1] as ScreenCallReport).call).toMatchObject({
      title: 'New chat',
      mode: 'call',
      paused: false,
      line: 'Connecting…',
      sessionId: null,
    });
  });

  it('puts the key the app gave it in every report, and leaves it nowhere a framed page could look', () => {
    window.patchScreenCallKey = 'key-of-this-display';
    stop = reportCallToApp({ postMessage: (m) => sent.push(JSON.parse(m)) });
    expect(window.patchScreenCallKey).toBeUndefined();
    seedCall('c1');
    expect(sent.map((m) => (m as ScreenCallReport).key)).toEqual([
      'key-of-this-display',
      'key-of-this-display',
    ]);
  });

  it('tells an app that takes it the colour at the foot of the page, once per change', () => {
    const feet = (): unknown[] =>
      sent.filter((m) => (m as { type: string }).type === 'patch.screen.foot');
    window.patchScreenCallKey = 'k';
    stop = reportCallToApp({ postMessage: (m) => sent.push(JSON.parse(m)) });
    reportFootToApp('rgb(1, 2, 3)');
    expect(feet()).toEqual([]);
    stop();
    window.patchScreenCallKey = 'k';
    window.patchScreenFoot = true;
    stop = reportCallToApp({ postMessage: (m) => sent.push(JSON.parse(m)) });
    reportFootToApp('rgb(1, 2, 3)');
    reportFootToApp(null);
    expect(feet()).toEqual([
      { type: 'patch.screen.foot', key: 'k', color: 'rgb(1, 2, 3)' },
      { type: 'patch.screen.foot', key: 'k', color: null },
    ]);
    delete window.patchScreenFoot;
  });

  it('sends nothing that has not changed', () => {
    stop = reportCallToApp({ postMessage: (m) => sent.push(m) });
    seedCall('c1');
    useVoiceStore.getState().setCallLevel(0.5);
    expect(sent).toHaveLength(2);
  });

  it('the notification’s Hang up ends the page’s call', () => {
    stop = reportCallToApp({ postMessage: () => {} });
    seedCall('c1');
    window.patchScreenCall!('stop');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(() => window.patchScreenCall!('dance')).toThrow();
  });

  it('in a browser, there is no app and nothing is sent', () => {
    stop = reportCallToApp(undefined);
    expect(window.patchScreenCall).toBeUndefined();
  });

  it('a paused call is reported paused', () => {
    seedCall('c1');
    const call = useVoiceStore.getState().call!;
    expect(screenCallOf({ ...call, paused: 'button' }, 'kitchen', 's1')).toMatchObject({
      title: 'kitchen',
      paused: true,
      sessionId: 's1',
    });
  });
});
