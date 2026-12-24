import { outbox, usePreferencesStore, requirePreferences } from '@patch/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('../api/ws.js', () => ({ getActiveWs: () => ({ send }) }));

import {
  startMeeting,
  listenHere,
  meetingSpeeds,
  setMeetingSpeed,
  setMeetingEngine,
  getRecordRaw,
  setRecordRaw,
  pauseMeeting,
} from '../lib/meetingControl.js';
import { useUiStore } from '../stores/uiStore.js';
import { useMeetingStore } from '../stores/meetingStore.js';

const controls = (): unknown[] =>
  outbox
    .list()
    .flatMap((e) => (e.kind === 'change' && e.name === 'meeting.control' ? [e.body] : []));

// A meeting belongs to a real chat. The new-chat screen's placeholder id 'new'
// has no host, so the server can only drop every frame sent for it.
describe('meetingControl on the new-chat placeholder', () => {
  const getUserMedia = vi.fn();
  beforeEach(() => {
    send.mockReset();
    getUserMedia.mockReset();
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    useMeetingStore.getState().reset();
  });

  it('startMeeting refuses with a visible error and opens no mic or capture', async () => {
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    await startMeeting('new');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(useMeetingStore.getState().capturingChatId).toBeNull();
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Couldn’t start meeting' }),
      expect.objectContaining({
        detail: expect.objectContaining({ message: expect.stringMatching(/chat/) }),
      }),
    );
  });

  it('listenHere refuses the same way', async () => {
    await listenHere('new');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('meeting speeds', () => {
  it('Normal takes its analysis interval from the account setting; Fast and Slow stay put', async () => {
    const prefs = requirePreferences();
    usePreferencesStore.setState({ preferences: { ...prefs, meetingAnalyseSeconds: 45 } });
    expect(meetingSpeeds()['normal']!.analyseSeconds).toBe(45);
    expect(meetingSpeeds()['fast']!.analyseSeconds).toBe(8);
    setMeetingSpeed('c1', 'normal');
    await vi.waitFor(() =>
      expect(controls()).toContainEqual(
        expect.objectContaining({
          action: 'tune',
          settings: { clipSeconds: 6, analyseSeconds: 45 },
        }),
      ),
    );
    usePreferencesStore.setState({ preferences: prefs });
  });
});

describe('meeting engine', () => {
  it("changes only the engine, keeping the meeting's timing", async () => {
    setMeetingEngine('c1', { clipSeconds: 3, analyseSeconds: 8 }, 'assemblyai');
    await vi.waitFor(() =>
      expect(controls()).toContainEqual(
        expect.objectContaining({
          action: 'tune',
          settings: { clipSeconds: 3, analyseSeconds: 8, engine: 'assemblyai' },
        }),
      ),
    );
  });
});

describe('opt-in raw recording', () => {
  it('is off until chosen, and remembered', () => {
    localStorage.removeItem('patch.meeting.record-raw');
    expect(getRecordRaw()).toBe(false);
    setRecordRaw(true);
    expect(getRecordRaw()).toBe(true);
    setRecordRaw(false);
    expect(getRecordRaw()).toBe(false);
  });

  it('starting with it on and no desktop shell fails loudly instead of recording nothing', async () => {
    const getUserMedia = vi
      .fn()
      .mockResolvedValue({ getTracks: () => [], getAudioTracks: () => [] });
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    setRecordRaw(true);
    await startMeeting('c1');
    setRecordRaw(false);
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Couldn’t start meeting' }),
      expect.objectContaining({
        detail: expect.objectContaining({
          message: expect.stringMatching(/Raw recording needs the desktop/),
        }),
      }),
    );
    expect(useMeetingStore.getState().capturingChatId).toBeNull();
  });
});

describe('a control keeps the time it was pressed', () => {
  it('Pause carries the time of the press, however long it waits in the queue', () => {
    const before = Date.now();
    pauseMeeting('c1');
    expect(controls()).toEqual([
      expect.objectContaining({ action: 'pause', at: expect.any(Number) }),
    ]);
    expect((controls()[0] as { at: number }).at).toBeGreaterThanOrEqual(before);
  });
});
