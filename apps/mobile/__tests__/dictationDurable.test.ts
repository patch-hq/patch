// A dictation is kept on the phone as it is spoken, so a kill or an update does not lose it
// (spec/07 § Nothing said is lost). "Killing" the app is dropping the session's memory: the recordings
// stay where they are, as files do.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getComposerDraft, useComposerDraftStore, useChatStore } from '@patch/client';
import { readingOf } from '@patch/wire/recording-pieces';
import { useUiStore } from '../src/stores/uiStore';
import { __clearAllMmkv } from './stubs/mmkv';
import type * as dictationModule from '../src/lib/dictation';
import { recordings } from '../src/lib/recordings';

const sent = vi.hoisted(() => vi.fn());
const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/outbox', () => ({ outbox: { discard: vi.fn() }, sendMessage: sent }));
vi.mock('../src/lib/hookGate', () => ({ checkHeld: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/lib/dictation', async (orig) => ({
  ...(await orig<typeof dictationModule>()),
  transcribeReading: transcribe,
}));

import {
  dictationSession,
  resumeRecordings,
  useDictationSessionStore,
} from '../src/lib/dictationSession';

const session = () => useDictationSessionStore.getState().session;
const flush = () => new Promise((r) => setTimeout(r, 20));
const kill = () =>
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
const frame = (v: number) => new Int16Array(16000).fill(v);

/** Start a dictation on a fake engine that feeds `seconds` of audio, each second holding its own number. */
function dictate(seconds: number) {
  let onFrame!: (pcm: Int16Array) => void;
  let resolve!: (o: dictationModule.DictationOutcome) => void;
  const done = new Promise<dictationModule.DictationOutcome>((r) => (resolve = r));
  dictationSession.start({
    target: { key: 'c1', draft: false, label: 'Chat' },
    chatId: 'c1',
    engine: 'whisper',
    tidy: false,
    editor: false,
    factory: ((
      _c: string,
      _p: unknown,
      _e: unknown,
      _pe: unknown,
      o: { onFrame: typeof onFrame },
    ) => {
      onFrame = o.onFrame;
      return { finish: () => done };
    }) as unknown as typeof dictationModule.startDictation,
  });
  for (let i = 1; i <= seconds; i++) onFrame(frame(i));
  return { settleWith: resolve };
}

beforeEach(async () => {
  __clearAllMmkv();
  kill();
  useComposerDraftStore.getState()._reset();
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  sent.mockReset().mockResolvedValue('m1');
  transcribe.mockReset();
  for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
});

describe('a dictation kept on the phone as it is spoken', () => {
  it('survives a kill: the next launch reads it and lands its words where the dictation was, once', async () => {
    dictate(5);
    await flush();
    expect(await recordings.store.list('a1')).toHaveLength(1);
    kill();
    transcribe.mockResolvedValue('all five seconds');
    await resumeRecordings();
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    const read = transcribe.mock.calls[0]![0] as ReturnType<typeof readingOf>;
    expect(read.pcm.length).toBe(5 * 16000);
    expect(getComposerDraft('c1')).toBe('all five seconds');
    expect(session()).toBeNull();
    expect(await recordings.store.list('a1')).toHaveLength(0);
    await resumeRecordings();
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(getComposerDraft('c1')).toBe('all five seconds');
  });

  it('is removed when its words have landed, and when it is discarded', async () => {
    const run = dictate(2);
    const stopping = dictationSession.stop();
    run.settleWith({ kind: 'text', text: 'hello' });
    await stopping;
    await flush();
    expect(getComposerDraft('c1')).toBe('hello');
    expect(await recordings.store.list('a1')).toHaveLength(0);
    dictate(2);
    await flush();
    dictationSession.cancel();
    await flush();
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  it('is kept when it cannot be read, and read again at the next launch', async () => {
    const run = dictate(3);
    const stopping = dictationSession.stop();
    run.settleWith({
      kind: 'failed',
      reading: readingOf(new Int16Array(3 * 16000)),
      reason: 'offline',
    });
    await stopping;
    await flush();
    expect(session()?.phase).toBe('error');
    expect(await recordings.store.list('a1')).toHaveLength(1);
    kill();
    transcribe.mockResolvedValue('the three seconds');
    await resumeRecordings();
    await flush();
    expect(getComposerDraft('c1')).toBe('the three seconds');
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  it('a Send pressed before the kill is sent once after it, when the words are all there', async () => {
    dictate(4);
    dictationSession.requestSend();
    await flush();
    kill();
    transcribe.mockResolvedValue('please send this');
    await resumeRecordings();
    await flush();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith('c1', 'please send this', [], { held: true });
    await resumeRecordings();
    await flush();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('a launch that finds words already landed only removes the audio', async () => {
    dictate(2);
    await flush();
    const [m] = await recordings.store.list('a1');
    await recordings.store.patch(m!.id, { landed: true });
    kill();
    await resumeRecordings();
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  it('a recording from another account is left alone', async () => {
    await recordings.store.create({
      id: 'theirs',
      accountId: 'a2',
      startedAt: 1,
      target: { key: 'c9', draft: false, label: 'x' },
      sendAfter: false,
      landed: false,
    });
    await resumeRecordings();
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a2')).toHaveLength(1);
  });

  it('a new dictation is not started over a recording waiting to be read', async () => {
    dictate(2);
    await flush();
    kill();
    transcribe.mockReturnValue(new Promise(() => undefined));
    await resumeRecordings();
    const first = session()!.id;
    const factory = vi.fn();
    dictationSession.start({
      target: { key: 'c2', draft: false, label: 'Other' },
      chatId: 'c2',
      engine: 'whisper',
      tidy: false,
      editor: false,
      factory: factory as unknown as typeof dictationModule.startDictation,
    });
    expect(factory).not.toHaveBeenCalled();
    expect(session()!.id).toBe(first);
  });
});
