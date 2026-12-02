// screen/appCall.ts — inside the Patch app, the display page tells the app
// about its call (so the app's call notification shows it) and takes the
// notification's presses. In a browser nothing is sent.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ScreenCallReport } from '@patch/wire/screen-call';
import { reportCallToApp, screenCallOf } from '../screen/appCall.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useChatStore } from '../stores/chatStore.js';

vi.mock('../lib/voiceController.js', () => ({
  endVoiceCall: vi.fn(() => useVoiceStore.getState().endCall()),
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
    useVoiceStore.getState().startCall('c1', 'call');
    useVoiceStore.getState().endCall();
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

  it('sends nothing that has not changed', () => {
    stop = reportCallToApp({ postMessage: (m) => sent.push(m) });
    useVoiceStore.getState().startCall('c1', 'call');
    useVoiceStore.getState().setCallLevel(0.5);
    expect(sent).toHaveLength(2);
  });

  it('the notification’s Hang up ends the page’s call', () => {
    stop = reportCallToApp({ postMessage: () => {} });
    useVoiceStore.getState().startCall('c1', 'call');
    window.patchScreenCall!('stop');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(() => window.patchScreenCall!('dance')).toThrow();
  });

  it('in a browser, there is no app and nothing is sent', () => {
    stop = reportCallToApp(undefined);
    expect(window.patchScreenCall).toBeUndefined();
  });

  it('a paused call is reported paused', () => {
    useVoiceStore.getState().startCall('c1', 'call');
    const call = useVoiceStore.getState().call!;
    expect(screenCallOf({ ...call, paused: 'button' }, 'kitchen', 's1')).toMatchObject({
      title: 'kitchen',
      paused: true,
      sessionId: 's1',
    });
  });
});
