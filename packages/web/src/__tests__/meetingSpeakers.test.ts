import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('../api/ws.js', () => ({ getActiveWs: () => ({ send }) }));

let onClip: (source: 'mic' | 'system', wav: string) => void = () => undefined;
// Stopping delivers one last clip, as the real capture does, then resolves.
let lastClip: string | null = null;
vi.mock('../lib/meetingCapture.js', () => ({
  startMeetingCapture: (_s: unknown, cb: typeof onClip) => {
    onClip = cb;
    return {
      setPaused: vi.fn(),
      setClipSeconds: vi.fn(),
      stop: vi.fn(async () => {
        await Promise.resolve();
        if (lastClip) cb('mic', lastClip);
      }),
    };
  },
}));

import { startMeeting, endMeeting, NO_PARTICIPANTS_AFTER_MS } from '../lib/meetingControl.js';
import { useUiStore } from '../stores/uiStore.js';
import { meetingClipStore } from '../lib/meetingClipStore.js';
import { __resetMeetingAudioForTests } from '../lib/meetingAudio.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { outbox, usePresenceStore } from '@patch/client';

// 1 s of 16 kHz PCM16 + 44-byte header, base64.
const CLIP = btoa('a'.repeat(44 + 32000));

describe('meeting speaker names (desktop shell)', () => {
  let speakers: (e: { participants: string[]; speaking: string[] }) => void;
  let failed: (e: { message: string }) => void;
  const bridge = {
    startSystemAudio: vi.fn(async () => undefined),
    stopSystemAudio: vi.fn(),
    onSystemAudio: vi.fn(() => () => undefined),
    startMeetingSpeakers: vi.fn(),
    stopMeetingSpeakers: vi.fn(),
    onMeetingSpeakers: vi.fn((cb: typeof speakers) => {
      speakers = cb;
      return () => undefined;
    }),
    onMeetingSpeakersFailed: vi.fn((cb: typeof failed) => {
      failed = cb;
      return () => undefined;
    }),
  };

  beforeEach(async () => {
    send.mockReset();
    await meetingClipStore.clear();
    __resetMeetingAudioForTests();
    vi.useRealTimers();
    useMeetingStore.getState().reset();
    // A host that keeps no clips: the clips go as today's frames.
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    useMeetingStore.setState({
      byChat: { c1: { id: 'm', status: 'running', audio: { received: {}, failed: 0 } } as never },
    });
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) },
      configurable: true,
    });
    (window as unknown as { patch: unknown }).patch = bridge;
  });

  it('stamps a system clip with whoever was lit up, never a mic clip', async () => {
    await startMeeting('c1');
    expect(bridge.startMeetingSpeakers).toHaveBeenCalled();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(10_000);
    speakers({ participants: ['Priya'], speaking: ['Priya'] });
    now.mockReturnValue(11_000);
    onClip('system', CLIP);
    onClip('mic', CLIP);
    await vi.waitFor(() =>
      expect(send.mock.calls.filter((c) => c[0].type === 'meeting.audio')).toHaveLength(2),
    );
    const audio = send.mock.calls.map((c) => c[0]).filter((e) => e.type === 'meeting.audio');
    expect(audio[0]).toMatchObject({ source: 'system', speakerName: 'Priya' });
    expect(audio[1].speakerName).toBeUndefined();
    now.mockRestore();
  });

  it('sends no name when nobody is lit up', async () => {
    await startMeeting('c1');
    speakers({ participants: ['Priya'], speaking: [] });
    onClip('system', CLIP);
    await vi.waitFor(() =>
      expect(send.mock.calls.some((c) => c[0].type === 'meeting.audio')).toBe(true),
    );
    const e = send.mock.calls.map((c) => c[0]).find((x) => x.type === 'meeting.audio');
    expect(e.speakerName).toBeUndefined();
  });

  it('shows a speaker-reading failure and stops the watcher when the meeting ends', async () => {
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    await startMeeting('c1');
    failed({ message: 'Accessibility is not allowed' });
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'No speaker names' }),
      expect.objectContaining({ detail: expect.stringMatching(/Accessibility/) }),
    );
    endMeeting('c1');
    expect(bridge.stopMeetingSpeakers).toHaveBeenCalled();
  });

  it('sends the last clip to the host before it says the meeting has ended', async () => {
    await startMeeting('c1');
    useMeetingStore.setState({
      byChat: { c1: { id: 'm', status: 'running', audio: { received: {}, failed: 0 } } as never },
    });
    send.mockClear();
    lastClip = CLIP;
    endMeeting('c1');
    await vi.waitFor(() =>
      expect(
        outbox
          .list()
          .flatMap((e) => (e.kind === 'change' && e.name === 'meeting.control' ? [e.body] : [])),
      ).toContainEqual(expect.objectContaining({ chatId: 'c1', action: 'end' })),
    );
    // The clip was kept and sent before the End was made.
    expect(send.mock.calls.map((c) => c[0].type)).toEqual(['meeting.audio']);
    lastClip = null;
  });

  it('an End tells a host that keeps clips which ones this device still holds', async () => {
    await startMeeting('c1');
    useMeetingStore.setState({
      byChat: { c1: { id: 'm', status: 'running', audio: { received: {}, failed: 0 } } as never },
    });

    onClip('mic', CLIP);
    onClip('mic', CLIP);
    await vi.waitFor(() =>
      expect(send.mock.calls.filter((c) => c[0].type === 'meeting.audio')).toHaveLength(2),
    );
    endMeeting('c1');
    await vi.waitFor(() => {
      const end = outbox
        .list()
        .flatMap((e) =>
          e.kind === 'change'
            ? [e.body as { action?: string; held?: Record<string, unknown> }]
            : [],
        )
        .find((b) => b.action === 'end' && b.held);
      expect(Object.values(end!.held!)).toEqual([[[0, 1]]]);
    });
  });

  it('says so when the call app shows no participants, and stays quiet when it does', async () => {
    vi.useFakeTimers();
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    pushError.mockClear();
    await startMeeting('c1');
    vi.advanceTimersByTime(NO_PARTICIPANTS_AFTER_MS);
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'No speaker names' }),
      expect.objectContaining({ detail: expect.stringMatching(/No call participants found/) }),
    );
    endMeeting('c1');

    pushError.mockClear();
    await startMeeting('c1');
    speakers({ participants: ['Priya'], speaking: [] });
    vi.advanceTimersByTime(NO_PARTICIPANTS_AFTER_MS);
    expect(pushError).not.toHaveBeenCalled();
    endMeeting('c1');
  });
});
