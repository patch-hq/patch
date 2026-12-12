import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as VideoStub from '../__tests__/stubs/expo-video';
import { api } from '../src/api/rest';
import { chatIdOfKey, plainSpeech, useReadAloud } from '../src/lib/readAloud';
import { freshReply, latestAssistantSeq } from '../src/lib/readEverything';
import { chatKebabItems as kebabItems } from '../src/lib/chatActions';

type KebabState = Parameters<typeof kebabItems>[1];
const chatKebabItems = (chatId: string, state: KebabState): string[] =>
  kebabItems(chatId, state).map((i) => i.label);
import { useUiStore } from '../src/stores/uiStore';
import type { ChatEventEntry } from '../src/stores/chatStore';

const video = VideoStub as unknown as typeof VideoStub;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function msg(seq: number, over: Partial<ChatEventEntry> = {}): ChatEventEntry {
  return { seq, kind: 'message', role: 'assistant', content: `m${seq}`, ...over } as ChatEventEntry;
}

beforeEach(() => {
  video.__resetVideo();
  vi.restoreAllMocks();
  useReadAloud.setState({ speaking: null, loading: false, readAll: false, rate: 1 });
});

describe('plainSpeech', () => {
  it('drops markup, and skips code silently (spec/07 § What a call skips)', () => {
    expect(plainSpeech('# Hi\n\n**bold** [link](http://x) `c`\n\n```\ncode\n```')).toBe(
      'Hi. bold link c',
    );
  });
});

describe('useReadAloud', () => {
  it('asks the host for the clip and plays it as a media session', async () => {
    const clip = vi.spyOn(api, 'ttsClip').mockResolvedValue('AAAA');
    useReadAloud.getState().speak('chat1:4', '**hello**');
    expect(useReadAloud.getState().speaking).toBe('chat1:4');
    expect(useReadAloud.getState().loading).toBe(true);
    await flush();
    expect(clip).toHaveBeenCalledWith('chat1', 'hello');
    const [p] = video.__players();
    expect(p?.playing).toBe(true);
    expect(p?.showNowPlayingNotification).toBe(true);
    expect(p?.staysActiveInBackground).toBe(true);
    expect(useReadAloud.getState().loading).toBe(false);
    p?.emit('playToEnd');
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(p?.released).toBe(true);
  });
  it('throws on empty text', () => {
    expect(() => useReadAloud.getState().speak('a:1', '  ')).toThrow();
  });
  it('stop clears playing and releases the player', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue('AAAA');
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    useReadAloud.getState().stop();
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(video.__players()[0]?.released).toBe(true);
  });
  it('a clip that arrives after stop is never played', async () => {
    let done: (v: string) => void = () => {};
    vi.spyOn(api, 'ttsClip').mockReturnValue(new Promise((r) => (done = r)));
    useReadAloud.getState().speak('a:1', 'hello');
    useReadAloud.getState().stop();
    done('AAAA');
    await flush();
    expect(video.__players()).toHaveLength(0);
  });
  it('a host failure surfaces as a toast, not silence', async () => {
    vi.spyOn(api, 'ttsClip').mockRejectedValue(new Error('voice engine is not ready'));
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(JSON.stringify(useUiStore.getState())).toContain('Read aloud failed');
    expect(JSON.stringify(useUiStore.getState())).toContain('voice engine is not ready');
  });
  it('a player error surfaces as a toast', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue('AAAA');
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    video.__players()[0]?.emit('statusChange', { status: 'error', error: { message: 'bad wav' } });
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(JSON.stringify(useUiStore.getState())).toContain('Read aloud failed');
    expect(JSON.stringify(useUiStore.getState())).toContain('bad wav');
  });
  it('the speed is set, persists, and applies to a clip already playing', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue('AAAA');
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    useReadAloud.getState().setRate(1.25);
    expect(useReadAloud.getState().rate).toBe(1.25);
    expect(video.__players()[0]?.playbackRate).toBe(1.25);
  });
  it('read-all turning off stops playback and persists', () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue('AAAA');
    useReadAloud.getState().setReadAll(true);
    useReadAloud.getState().speak('a:1', 'hello');
    useReadAloud.getState().setReadAll(false);
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(useReadAloud.getState().readAll).toBe(false);
  });
  it('the chat comes from the message key', () => {
    expect(chatIdOfKey('01H:AB:12')).toBe('01H:AB');
    expect(() => chatIdOfKey('nokey')).toThrow();
  });
});

describe('freshReply', () => {
  const now = 1_000_000;
  it('picks only settled, new, recent assistant replies', () => {
    const tl = [
      msg(1, { messageAt: now - 1000 }),
      msg(3, { messageAt: now - 120_000 }),
      msg(4, { messageAt: now - 1000, role: 'user' }),
      msg(5, { messageAt: now - 1000 }),
    ];
    expect(freshReply(tl, 1, now)?.seq).toBe(5);
    expect(freshReply(tl, 5, now)).toBeUndefined();
  });
  it('latestAssistantSeq is the newest assistant seq', () => {
    expect(latestAssistantSeq([msg(1), msg(2), msg(3, { role: 'user' })])).toBe(2);
  });
});

describe('kebab', () => {
  it('offers Read aloud, ticked while everything is read aloud', () => {
    const plain = {
      pinned: false,
      snoozed: false,
      archived: false,
      hidden: false,
      disabled: false,
    };
    expect(chatKebabItems('01HXREGULAR', plain)).toContain('Read aloud');
    expect(chatKebabItems('01HXREGULAR', { ...plain, readAll: true })).toContain('Read aloud');
  });
  it('carries no speed control: the speed is in Settings → Chats', () => {
    const items = chatKebabItems('01HXREGULAR', {
      pinned: false,
      snoozed: false,
      archived: false,
      hidden: false,
      disabled: false,
    });
    expect(items.some((l) => l.startsWith('Reading speed'))).toBe(false);
  });
  it('refuses a speed it does not offer', () => {
    expect(() => useReadAloud.getState().setRate(3)).toThrow('unknown read-aloud speed: 3');
  });
});
