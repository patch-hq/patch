import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePresenceStore } from '@patch/client';
import type { MeetingState } from '@patch/wire';
import { setActiveWs } from '../api/ws.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import {
  __resetMeetingAudioForTests,
  discardHeldMeetingAudio,
  flushMeetingAudio,
  heldMeetingSeconds,
  keepMeetingClip,
  startMeetingAudio,
  useHeldMeetingAudio,
} from './meetingAudio.js';
import { meetingClipStore, type HeldClip } from './meetingClipStore.js';

const jwt = `x.${btoa(JSON.stringify({ sub: 'a1' }))}.y`;
vi.mock('./credential.js', () => ({
  accountIdOf: () => 'a1',
  loadCredential: () => jwt,
}));

// One second of 16 kHz PCM16 plus the 44-byte header.
const wav = btoa('a'.repeat(32044));
const clip = (seq: number, over: Partial<HeldClip> = {}): HeldClip => ({
  accountId: 'a1',
  chatId: 'c1',
  capture: 'cap',
  source: 'mic',
  seq,
  capturedAt: 1000 + seq,
  device: 'Laptop',
  audioBase64: wav,
  ...over,
});
const state = (audio?: MeetingState['audio']): MeetingState =>
  ({ id: 'm', status: 'running', ...(audio ? { audio } : {}) }) as unknown as MeetingState;
const sentFrames = vi.fn();
const link = (): void => {
  usePresenceStore.setState({ connection: 'connected' });
  setActiveWs({ send: sentFrames } as never);
};

beforeEach(async () => {
  await meetingClipStore.clear();
  __resetMeetingAudioForTests();
  sentFrames.mockReset();
  useMeetingStore.setState({ byChat: {} });
  link();
});

describe('meeting audio held on this device', () => {
  it('stays until the host lists it, then goes', async () => {
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await keepMeetingClip(clip(0));
    expect(sentFrames).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'meeting.audio', capture: 'cap', seq: 0, capturedAt: 1000 }),
    );
    expect(await meetingClipStore.all()).toHaveLength(1);
    expect(useHeldMeetingAudio.getState().byChat.c1?.clips).toBe(1);
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);

    useMeetingStore.setState({
      byChat: { c1: state({ received: { 'cap/mic': [[0, 0]] }, failed: 0 }) },
    });
    await flushMeetingAudio();
    expect(await meetingClipStore.all()).toHaveLength(0);
    expect(useHeldMeetingAudio.getState().byChat.c1).toBeUndefined();
  });

  it('waits while the link is down and sends when it is back', async () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    startMeetingAudio();
    await keepMeetingClip(clip(0));
    expect(sentFrames).not.toHaveBeenCalled();
    expect(await meetingClipStore.all()).toHaveLength(1);
    link();
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);
  });

  it('sends the old frame to a host that keeps no clips, and keeps nothing for it', async () => {
    useMeetingStore.setState({ byChat: { c1: state() } });
    await keepMeetingClip(clip(0));
    const frame = sentFrames.mock.calls[0]![0];
    expect(frame).not.toHaveProperty('seq');
    expect(await meetingClipStore.all()).toHaveLength(0);
  });

  it('asks once what the host keeps when the meeting is not known yet', async () => {
    await keepMeetingClip(clip(0));
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);
    expect(sentFrames).toHaveBeenCalledWith({ type: 'meeting.get_request', chatId: 'c1' });
    expect(await meetingClipStore.all()).toHaveLength(1);
  });

  it('discards one meeting only, and counts minutes for the sign-out question', async () => {
    await meetingClipStore.put(clip(0));
    await meetingClipStore.put(clip(1, { chatId: 'c2' }));
    expect(await heldMeetingSeconds()).toBeCloseTo(2, 0);
    await discardHeldMeetingAudio('c1');
    const left = await meetingClipStore.all();
    expect(left.map((c) => c.chatId)).toEqual(['c2']);
  });

  it('rejects when the browser will not keep a clip', async () => {
    const put = vi.spyOn(meetingClipStore, 'put').mockRejectedValueOnce(new Error('full'));
    await expect(keepMeetingClip(clip(0))).rejects.toThrow('full');
    put.mockRestore();
    expect(sentFrames).not.toHaveBeenCalled();
  });
});
