import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, TTS_CLIP_MAX_CHARS } from '@patch/wire';
import {
  api,
  chatIdOfKey,
  createReadAloud,
  speechClips,
  usePreferencesStore,
  useReadEverything,
  type ChatEventEntry,
  type ReadAloudStore,
} from '../src/index.js';
import { memory, toasts } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const wav = new ArrayBuffer(2);

interface Playing {
  end(): void;
  fail(e: Error): void;
}
let playing: Playing[];
let stopped: number;
let clip: MockInstance<typeof api.ttsClip>;

const store = (): ReadAloudStore =>
  createReadAloud({
    play: () => new Promise<void>((end, fail) => void playing.push({ end, fail })),
    stop: () => void stopped++,
  });
const sentence = (letter: string, length: number): string => `${letter.repeat(length - 1)}.`;
const THREE_CLIPS = ['a', 'b', 'c'].map((l) => sentence(l, 100)).join(' ');

beforeEach(() => {
  memory.clear();
  playing = [];
  stopped = 0;
  clip = vi.spyOn(api, 'ttsClip').mockResolvedValue(wav);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('speechClips', () => {
  it('fills each short clip with whole sentences', () => {
    const [a, b, c] = [sentence('a', 70), sentence('b', 70), sentence('c', 70)];
    expect(speechClips(`${a} ${b} ${c}`)).toEqual([`${a} ${b}`, c]);
  });
  it('never cuts a sentence the server will take whole', () => {
    const long = sentence('a', 900);
    expect(speechClips(`Hi. ${long} Bye.`)).toEqual(['Hi.', long, 'Bye.']);
  });
  it('cuts a sentence longer than the server takes', () => {
    expect(speechClips('a'.repeat(TTS_CLIP_MAX_CHARS + 5)).map((c) => c.length)).toEqual([
      TTS_CLIP_MAX_CHARS,
      5,
    ]);
  });
  it('has nothing to say for nothing', () => {
    expect(speechClips('')).toEqual([]);
  });
});

describe('createReadAloud', () => {
  it('asks the message’s chat for the clip, plays it, and is done at its end', async () => {
    const s = store();
    s.getState().speak('01H:AB:4', '**hello**');
    expect(s.getState()).toMatchObject({ speaking: '01H:AB:4', loading: true });
    await flush();
    expect(clip).toHaveBeenCalledWith('01H:AB', 'hello');
    expect(s.getState().loading).toBe(false);
    playing[0]!.end();
    await flush();
    expect(s.getState().speaking).toBeNull();
  });

  it('plays a long message clip after clip, fetching the next while one plays', async () => {
    const s = store();
    s.getState().speak('c:1', THREE_CLIPS);
    await flush();
    expect(clip).toHaveBeenCalledTimes(2);
    expect(playing).toHaveLength(1);
    playing[0]!.end();
    await flush();
    expect(playing).toHaveLength(2);
  });

  it('never plays a clip that arrives after stop', async () => {
    const s = store();
    s.getState().speak('c:1', 'hello');
    s.getState().stop();
    await flush();
    expect(playing).toHaveLength(0);
    expect(s.getState()).toMatchObject({ speaking: null, loading: false });
  });

  it('a stop between clips ends the message', async () => {
    const s = store();
    s.getState().speak('c:1', THREE_CLIPS);
    await flush();
    s.getState().stop();
    playing[0]!.end();
    await flush();
    expect(playing).toHaveLength(1);
  });

  it('a second message replaces the first, whose failure is then nobody’s', async () => {
    const s = store();
    s.getState().speak('c:1', 'first');
    await flush();
    s.getState().speak('c:2', 'second');
    playing[0]!.fail(new Error('cut'));
    await flush();
    expect(s.getState().speaking).toBe('c:2');
    expect(toasts.errors).toEqual([]);
  });

  it.each([
    [
      'a refused clip',
      () => void clip.mockRejectedValue(new Error('no voice')),
      'hello',
      'no voice',
    ],
    ['a message with nothing to read', () => undefined, '```\nx\n```', 'Nothing to read'],
  ])('%s is said', async (_name, arrange, text, detail) => {
    arrange();
    const s = store();
    s.getState().speak('c:1', text);
    await flush();
    expect(s.getState().speaking).toBeNull();
    expect(toasts.errors).toHaveLength(1);
    expect(String(toasts.errors[0]!.opts?.detail)).toContain(detail);
  });

  it('a clip that will not play is said, and the player released', async () => {
    const s = store();
    s.getState().speak('c:1', 'hello');
    await flush();
    const before = stopped;
    playing[0]!.fail(new Error('bad wav'));
    await flush();
    expect(stopped).toBeGreaterThan(before);
    expect(toasts.errors).toHaveLength(1);
  });

  it('a failure nobody asked for is logged, not shown', async () => {
    clip.mockRejectedValue(new Error('no voice'));
    const s = store();
    s.getState().speak('c:1', 'hello', { quiet: true });
    await flush();
    expect(toasts.errors).toEqual([]);
    expect(console.error).toHaveBeenCalled();
  });

  it('a new reply never cuts off a message somebody pressed, and does replace another reply', async () => {
    const s = store();
    s.getState().speak('c:1', 'pressed');
    s.getState().speak('c:2', 'new reply', { quiet: true });
    expect(s.getState().speaking).toBe('c:1');
    s.getState().stop();
    s.getState().speak('c:2', 'new reply', { quiet: true });
    s.getState().speak('c:3', 'newer reply', { quiet: true });
    expect(s.getState().speaking).toBe('c:3');
  });

  it('Read everything is kept, and turning it off stops what is playing', async () => {
    const s = store();
    s.getState().setReadAll(true);
    expect(store().getState().readAll).toBe(true);
    s.getState().speak('c:1', 'hello');
    s.getState().setReadAll(false);
    expect(s.getState().speaking).toBeNull();
    expect(store().getState().readAll).toBe(false);
  });

  it('stops when the feature is switched off, and for no other setting', () => {
    const set = (patch: object): void =>
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: true, ...patch },
      });
    set({});
    const s = store();
    s.getState().setReadAll(true);
    s.getState().speak('c:1', 'hello');
    set({ autoUpdateHosts: false });
    expect(s.getState()).toMatchObject({ speaking: 'c:1', readAll: true });
    set({ experimentalReadAloud: false });
    expect(s.getState()).toMatchObject({ speaking: null, readAll: false });
  });

  it('refuses a key that names no chat', () => {
    expect(() => chatIdOfKey('nokey')).toThrow('not a chat message key');
  });
});

describe('useReadEverything', () => {
  const msg = (seq: number, over: Partial<ChatEventEntry> = {}): ChatEventEntry =>
    ({
      seq,
      kind: 'message',
      role: 'assistant',
      content: `m${seq}`,
      messageAt: Date.now(),
      ...over,
    }) as ChatEventEntry;

  let roots: ReturnType<typeof create>[] = [];
  afterEach(() => {
    act(() => roots.forEach((r) => r.unmount()));
    roots = [];
  });

  function open(first: ChatEventEntry[], { on = true, readAll = true, callLive = false } = {}) {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: on },
    });
    const s = store();
    s.setState({ readAll });
    const speak = vi.fn();
    s.setState({ speak });
    const Probe = (p: { chatId: string; timeline: ChatEventEntry[] }): null => {
      useReadEverything(s, p.chatId, p.timeline, callLive);
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe, { chatId: 'c', timeline: first }));
    });
    roots.push(root);
    return {
      speak,
      show: (timeline: ChatEventEntry[], chatId = 'c') =>
        act(() => root.update(createElement(Probe, { chatId, timeline }))),
    };
  }

  it('reads the newest reply that settles while open, never what was there', () => {
    const { speak, show } = open([]);
    show([msg(1)]);
    expect(speak).not.toHaveBeenCalled();
    show([msg(1), msg(4), msg(3)]);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith('c:4', 'm4', { quiet: true });
  });

  it('starts again in another chat', () => {
    const { speak, show } = open([msg(1)]);
    show([msg(9)], 'other');
    expect(speak).not.toHaveBeenCalled();
  });

  it('reads a reply whose text has gone as nothing', () => {
    const { speak, show } = open([msg(1, { role: 'user' })]);
    show([msg(2, { content: undefined })]);
    expect(speak).toHaveBeenCalledWith('c:2', '', { quiet: true });
  });

  it.each([
    ['still being written', { streaming: true }],
    ['the user’s own', { role: 'user' }],
    ['old', { messageAt: Date.now() - 120_000 }],
    ['undated', { messageAt: undefined }],
  ])('skips a message that is %s', (_name, over) => {
    const { speak, show } = open([msg(1)]);
    show([msg(1), msg(2, over as Partial<ChatEventEntry>)]);
    expect(speak).not.toHaveBeenCalled();
  });

  it.each([
    ['the feature is off', { on: false }],
    ['Read everything is off', { readAll: false }],
    ['a call is live', { callLive: true }],
  ])('is silent while %s', (_name, given) => {
    const { speak, show } = open([msg(1)], given);
    show([msg(1), msg(2)]);
    expect(speak).not.toHaveBeenCalled();
  });
});
