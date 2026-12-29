import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitChange, useChatStore, usePresenceStore } from '@patch/client';
import type { MeetingState } from '@patch/wire';
import { setActiveWs } from '../api/ws.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { useUiStore } from '../stores/uiStore.js';
import {
  __resetMeetingAudioForTests,
  discardHeldMeetingAudio,
  flushMeetingAudio,
  heldClipRanges,
  heldMeetingSeconds,
  keepMeetingClip,
  MAX_CLIPS_IN_FLIGHT,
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
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  setActiveWs({ send: sentFrames } as never);
};

beforeEach(async () => {
  await meetingClipStore.clear();
  __resetMeetingAudioForTests();
  sentFrames.mockReset();
  useMeetingStore.setState({ byChat: {} });
  useChatStore.setState({ chats: {} });
  usePresenceStore.setState({ hosts: {} });
  link();
});

describe('meeting audio held on this device', () => {
  it('stays until the host lists it, then goes', async () => {
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await keepMeetingClip(clip(0));
    expect(sentFrames).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'meeting.audio',
        capture: 'cap',
        seq: 0,
        capturedAt: 1000,
        sentAt: expect.any(Number),
      }),
    );
    expect(await meetingClipStore.facts()).toHaveLength(1);
    expect(useHeldMeetingAudio.getState().byChat.c1?.clips).toBe(1);
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);

    useMeetingStore.setState({
      byChat: { c1: state({ received: { 'cap/mic': [[0, 0]] }, failed: 0 }) },
    });
    await flushMeetingAudio();
    expect(await meetingClipStore.facts()).toHaveLength(0);
    expect(useHeldMeetingAudio.getState().byChat.c1).toBeUndefined();
  });

  it('waits while the link is down and sends when it is back', async () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    startMeetingAudio();
    await keepMeetingClip(clip(0));
    expect(sentFrames).not.toHaveBeenCalled();
    expect(await meetingClipStore.facts()).toHaveLength(1);
    link();
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);
  });

  it('keeps a clip for a host whose state does not say it keeps clips, and sends nothing until it does', async () => {
    useMeetingStore.setState({ byChat: { c1: state() } });
    await keepMeetingClip(clip(0));
    expect(sentFrames).not.toHaveBeenCalled();
    expect(await meetingClipStore.facts()).toHaveLength(1);
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledWith(expect.objectContaining({ seq: 0 }));
  });

  it("sends a clip again when the host lists later clips of its lane but not it, so lost clips do not fill every chat's places", async () => {
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    for (let i = 0; i < 4; i++) await meetingClipStore.put(clip(i));
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(MAX_CLIPS_IN_FLIGHT);
    // The host lost clip 0 and holds 1 and 2; the link never dropped.
    useMeetingStore.setState({
      byChat: { c1: state({ received: { 'cap/mic': [[1, 2]] }, failed: 0 }) },
    });
    await flushMeetingAudio();
    const seqs = sentFrames.mock.calls.map((c) => c[0].seq);
    expect(seqs).toEqual([0, 1, 2, 0, 3]);
  });

  it('asks once what the host keeps when the meeting is not known yet', async () => {
    await keepMeetingClip(clip(0));
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);
    expect(sentFrames).toHaveBeenCalledWith({ type: 'meeting.get_request', chatId: 'c1' });
    expect(await meetingClipStore.facts()).toHaveLength(1);
  });

  it('discards one meeting only, and counts minutes for the sign-out question', async () => {
    await meetingClipStore.put(clip(0));
    await meetingClipStore.put(clip(1, { chatId: 'c2' }));
    expect(await heldMeetingSeconds()).toBeCloseTo(2, 0);
    await discardHeldMeetingAudio('c1');
    const left = await meetingClipStore.facts();
    expect(left.map((c) => c.chatId)).toEqual(['c2']);
    expect(await meetingClipStore.audio(left[0]!.key)).toBe(wav);
  });

  it('rejects when the browser will not keep a clip', async () => {
    const put = vi.spyOn(meetingClipStore, 'put').mockRejectedValueOnce(new Error('full'));
    await expect(keepMeetingClip(clip(0))).rejects.toThrow('full');
    put.mockRestore();
    expect(sentFrames).not.toHaveBeenCalled();
  });

  it('sends only a few clips at a time and the next as receipts arrive', async () => {
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    for (let i = 0; i < 6; i++) await meetingClipStore.put(clip(i));
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(MAX_CLIPS_IN_FLIGHT);
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(MAX_CLIPS_IN_FLIGHT);
    useMeetingStore.setState({
      byChat: { c1: state({ received: { 'cap/mic': [[0, 1]] }, failed: 0 }) },
    });
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(MAX_CLIPS_IN_FLIGHT + 2);
  });

  it('reads the audio of the clips it sends and of no others', async () => {
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    for (let i = 0; i < 8; i++) await meetingClipStore.put(clip(i));
    const audio = vi.spyOn(meetingClipStore, 'audio');
    await flushMeetingAudio();
    expect(audio).toHaveBeenCalledTimes(MAX_CLIPS_IN_FLIGHT);
    audio.mockRestore();
  });

  it('does not send again because another host changed, but does when its own host comes back', async () => {
    startMeetingAudio();
    useChatStore.setState({ chats: { c1: { hostId: 'h1' } } } as never);
    const hosts = (h1: boolean) =>
      ({
        h1: { hostId: 'h1', online: h1 },
        h2: { hostId: 'h2', online: true },
      }) as never;
    usePresenceStore.setState({ hosts: hosts(true) });
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await keepMeetingClip(clip(0));
    expect(sentFrames).toHaveBeenCalledTimes(1);
    usePresenceStore.setState({
      hosts: { ...(hosts(true) as object), h2: { hostId: 'h2', online: false } } as never,
    });
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(1);
    usePresenceStore.setState({ hosts: hosts(false) });
    usePresenceStore.setState({ hosts: hosts(true) });
    await flushMeetingAudio();
    expect(sentFrames).toHaveBeenCalledTimes(2);
  });

  it('drops the audio of a meeting the host says is gone, and says so', async () => {
    startMeetingAudio();
    const push = vi.spyOn(useUiStore.getState(), 'pushError');
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await keepMeetingClip(clip(0));
    useMeetingStore.setState({ byChat: { c1: null } });
    await vi.waitFor(async () => expect(await meetingClipStore.facts()).toHaveLength(0));
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Meeting audio dropped' }),
      expect.anything(),
    );
    expect(useHeldMeetingAudio.getState().byChat.c1).toBeUndefined();
  });

  it('keeps the audio when the null is only that the meeting has not started yet', async () => {
    startMeetingAudio();
    useMeetingStore.setState({ byChat: { c1: null }, capturingChatId: 'c1' });
    await meetingClipStore.put(clip(0));
    useMeetingStore.setState({ byChat: { c1: null, c2: null } });
    await flushMeetingAudio();
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    useMeetingStore.setState({ byChat: { c1: null } });
    await new Promise((r) => setTimeout(r, 20));
    expect(await meetingClipStore.facts()).toHaveLength(1);
    useMeetingStore.setState({ capturingChatId: null });
  });

  it('two tabs sending the same clip lose nothing: the second finds it gone and sends nothing', async () => {
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await meetingClipStore.put(clip(0));
    const [other] = await meetingClipStore.facts();
    // The other tab's receipt removes it between this tab reading the facts and reading the audio.
    const audio = vi.spyOn(meetingClipStore, 'audio').mockImplementationOnce(async () => {
      await meetingClipStore.remove(other!);
      return undefined;
    });
    await flushMeetingAudio();
    audio.mockRestore();
    expect(sentFrames).not.toHaveBeenCalled();
    expect(await meetingClipStore.facts()).toHaveLength(0);
  });

  describe('a host that is down', () => {
    const hosts = (h1: boolean) =>
      ({ h1: { hostId: 'h1', online: h1 }, h2: { hostId: 'h2', online: true } }) as never;
    const twoChats = (h1: boolean): void => {
      useChatStore.setState({ chats: { c1: { hostId: 'h1' }, c2: { hostId: 'h2' } } } as never);
      usePresenceStore.setState({ hosts: hosts(h1) });
      const open = state({ received: {}, failed: 0 });
      useMeetingStore.setState({ byChat: { c1: open, c2: open } });
    };

    it('takes no place in flight: another host’s meeting still sends', async () => {
      twoChats(false);
      for (let i = 0; i < MAX_CLIPS_IN_FLIGHT + 1; i++) await meetingClipStore.put(clip(i));
      await meetingClipStore.put(clip(0, { chatId: 'c2' }));
      await flushMeetingAudio();
      const chats = sentFrames.mock.calls.map((c) => c[0].chatId);
      expect(chats).toEqual(['c2']);
    });

    it('sends when it comes back, though it was down when the page opened', async () => {
      twoChats(false);
      startMeetingAudio();
      await meetingClipStore.put(clip(0));
      await flushMeetingAudio();
      expect(sentFrames).not.toHaveBeenCalled();
      usePresenceStore.setState({ hosts: hosts(true) });
      await vi.waitFor(() => expect(sentFrames).toHaveBeenCalledTimes(1));
    });
  });

  it('says which clips are held as ranges, per run and lane', async () => {
    for (const seq of [0, 1, 2, 5]) await meetingClipStore.put(clip(seq));
    await meetingClipStore.put(clip(0, { source: 'system' }));
    await meetingClipStore.put(clip(0, { chatId: 'c2' }));
    expect(await heldClipRanges('c1')).toEqual({
      'cap/mic': [
        [0, 2],
        [5, 5],
      ],
      'cap/system': [[0, 0]],
    });
  });

  it('keeps the audio when the null is only that a Start is still waiting to be sent', async () => {
    startMeetingAudio();
    usePresenceStore.setState({ connection: 'reconnecting' });
    await submitChange('meeting.control', { chatId: 'c1', action: 'start' });
    useMeetingStore.setState({ byChat: { c1: state({ received: {}, failed: 0 }) } });
    await meetingClipStore.put(clip(0));
    useMeetingStore.setState({ byChat: { c1: null } });
    await new Promise((r) => setTimeout(r, 30));
    expect(await meetingClipStore.facts()).toHaveLength(1);
  });
});
