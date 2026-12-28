// The dictation session as a state machine: every way it can end goes through
// one settle, applied only while that dictation is still the current one.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SurfaceFailure } from '@patch/wire';
import {
  useChatStore,
  getComposerDraft,
  setComposerDraft,
  useComposerDraftStore,
  useUnreadReads,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { __clearAllMmkv } from './stubs/mmkv';
import type { DictationOutcome } from '../src/lib/dictation';
import { readingOf } from '@patch/wire/recording-pieces';
import type * as dictationModule from '../src/lib/dictation';

const sent = vi.hoisted(() => vi.fn());
const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/outbox', () => ({ outbox: { discard: vi.fn() }, sendMessage: sent }));
vi.mock('../src/lib/hookGate', () => ({ checkHeld: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/lib/dictation', async (orig) => ({
  ...(await orig<typeof dictationModule>()),
  transcribeReading: transcribe,
}));

import { dictationSession, useDictationSessionStore } from '../src/lib/dictationSession';
import { registerWordSink } from '../src/lib/dictationWords';
import { recordings } from '../src/lib/recordings';

const session = () => useDictationSessionStore.getState().session;
const unread = () => Object.values(useUnreadReads.getState().reads);
const toasts = () => useUiStore.getState().errors.length;

interface Run {
  partial: (t: string) => void;
  error: (m: SurfaceFailure) => void;
  finish: ReturnType<typeof vi.fn>;
  settleWith: (o: DictationOutcome) => void;
  /** The microphone gives `seconds` of audio. */
  frames: (seconds: number) => void;
}

/** Start a dictation whose finish() resolves when the test says so. */
function begin(key = 'c1', draft = false): Run {
  const run = {} as Run;
  let resolve!: (o: DictationOutcome) => void;
  const done = new Promise<DictationOutcome>((r) => (resolve = r));
  run.finish = vi.fn(() => done);
  run.settleWith = (o) => resolve(o);
  dictationSession.start({
    target: { key, draft, label: 'Chat' },
    chatId: key,
    engine: 'whisper',
    tidy: false,
    editor: false,
    factory: ((
      _c: string,
      onPartial: Run['partial'],
      onError: Run['error'],
      _pe: unknown,
      o: { onFrame: (pcm: Int16Array) => void },
    ) => {
      run.partial = onPartial;
      run.error = onError;
      run.frames = (seconds) => {
        for (let i = 0; i < seconds; i++) o.onFrame(new Int16Array(16000));
      };
      return { finish: run.finish };
    }) as unknown as typeof dictationModule.startDictation,
  });
  return run;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const recording = () => readingOf(new Int16Array(16000));
const rows = (id: string) =>
  (useChatStore.getState().timelines[id] ?? []).filter((e) => e.transcribing);

beforeEach(async () => {
  __clearAllMmkv();
  for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useUnreadReads.setState({ reads: {} });
  useComposerDraftStore.getState()._reset();
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  sent.mockReset().mockResolvedValue('m1');
  transcribe.mockReset();
});

describe('dictation session — ending', () => {
  it('stop lands the words in the draft and ends the session', async () => {
    setComposerDraft('c1', 'typed');
    const run = begin();
    expect(session()?.phase).toBe('listening');
    const stopping = dictationSession.stop();
    expect(session()?.phase).toBe('transcribing');
    run.settleWith({ kind: 'text', text: 'hello' });
    await stopping;
    expect(getComposerDraft('c1')).toBe('typed hello');
    expect(session()).toBeNull();
  });

  it('cancel during transcribing lands nothing, discards the recording and takes the row away', async () => {
    const run = begin();
    dictationSession.requestSend();
    expect(rows('c1')).toHaveLength(1);
    dictationSession.cancel();
    expect(run.finish).toHaveBeenLastCalledWith(false);
    expect(rows('c1')).toHaveLength(0);
    expect(session()).toBeNull();
  });

  it('a result arriving after cancel lands nowhere and leaves the next dictation alone', async () => {
    const first = begin();
    const stopping = dictationSession.stop();
    dictationSession.cancel();
    const second = begin();
    first.settleWith({ kind: 'text', text: 'too late' });
    await stopping;
    expect(getComposerDraft('c1')).toBe('');
    expect(session()?.phase).toBe('listening');
    expect(session()?.id).not.toBeUndefined();
    second.partial('still here');
    expect(session()?.partial).toBe('still here');
  });

  it('starting a dictation gives way to the one before it', () => {
    const first = begin('c1');
    begin('c2');
    expect(first.finish).toHaveBeenCalledWith(false);
    expect(session()?.target.key).toBe('c2');
  });

  it.each([
    ['no-audio', { kind: 'no-audio' }],
    ['too-short', { kind: 'too-short', ms: 100 }],
    ['no-speech', { kind: 'no-speech' }],
  ] as [string, DictationOutcome][])('%s names its cause and lands nothing', async (_n, o) => {
    const run = begin();
    const stopping = dictationSession.stop();
    run.settleWith(o);
    await stopping;
    expect(toasts()).toBe(1);
    expect(getComposerDraft('c1')).toBe('');
    expect(session()).toBeNull();
  });

  it('a finish that throws says so and ends the session', async () => {
    const run = begin();
    run.finish.mockRejectedValueOnce(new Error('groq 500'));
    await dictationSession.stop();
    expect(toasts()).toBe(1);
    expect(session()).toBeNull();
  });
});

describe('dictation session — one settle', () => {
  it('an engine error reads what was recorded instead, lands those words once, and says so', async () => {
    const run = begin();
    run.partial('half a thought');
    run.frames(2);
    transcribe.mockResolvedValue('the whole thought');
    run.error('the recogniser died');
    await flush();
    expect(getComposerDraft('c1')).toBe('the whole thought');
    expect(toasts()).toBe(1);
    expect(session()).toBeNull();
  });

  it('a host error is said in the table’s words, never the host’s own', async () => {
    const run = begin();
    run.error({
      code: 'auth_failed',
      message: 'voice token: signature mismatch — this host’s voice secret is not its server’s',
    });
    const [toast] = useUiStore.getState().errors;
    expect(toast?.message).toBe('Voice couldn’t start');
    expect(toast?.detail).toBe('Try again. If it keeps happening, report it.');
    expect(toast?.action?.label).toBe('Report a problem');
  });

  it('the engine error and finish() reporting the same failure read the recording once', async () => {
    const run = begin();
    run.partial('same words');
    run.frames(2);
    transcribe.mockResolvedValue('same words');
    const stopping = dictationSession.stop();
    run.error('died while finishing');
    run.settleWith({ kind: 'partial', text: 'same words', reason: 'died while finishing' });
    await stopping;
    await flush();
    expect(getComposerDraft('c1')).toBe('same words');
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toasts()).toBe(1);
  });

  it('finish() settling first leaves the engine’s later error with nothing to do', async () => {
    const run = begin();
    run.partial('same words');
    run.frames(2);
    transcribe.mockResolvedValue('same words');
    const stopping = dictationSession.stop();
    run.settleWith({ kind: 'partial', text: 'same words', reason: 'died' });
    await stopping;
    run.error('died');
    await flush();
    expect(getComposerDraft('c1')).toBe('same words');
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toasts()).toBe(1);
  });
});

describe('dictation session — send pressed mid-dictation', () => {
  it('with a composer on screen, lands through it and has it send', async () => {
    const take = vi.fn();
    const submit = vi.fn();
    const unregister = registerWordSink('c1', { take, submit });
    const run = begin();
    dictationSession.requestSend();
    run.settleWith({ kind: 'text', text: 'hello' });
    await flush();
    expect(take).toHaveBeenCalledWith('hello', 'caret');
    expect(submit).toHaveBeenCalledOnce();
    expect(sent).not.toHaveBeenCalled();
    unregister();
  });

  it('with none, lands in the draft and sends it, the row going first', async () => {
    const run = begin();
    dictationSession.requestSend();
    expect(rows('c1')).toHaveLength(1);
    run.settleWith({ kind: 'text', text: 'hello' });
    await flush();
    expect(rows('c1')).toHaveLength(0);
    expect(sent).toHaveBeenCalledWith('c1', 'hello', [], { held: true });
  });

  it('a retargeted dictation lands and sends under the same, new key', async () => {
    const run = begin('draft-1', true);
    dictationSession.requestSend();
    dictationSession.retarget('draft-1', 'chat-9', 'Brand new');
    run.settleWith({ kind: 'text', text: 'for the new chat' });
    await flush();
    expect(sent).toHaveBeenCalledWith('chat-9', 'for the new chat', [], { held: true });
  });

  it('a no-text outcome still sends what was typed', async () => {
    setComposerDraft('c1', 'typed');
    const run = begin();
    dictationSession.requestSend();
    run.settleWith({ kind: 'no-speech' });
    await flush();
    expect(sent).toHaveBeenCalledWith('c1', 'typed', [], { held: true });
  });

  it('a cut-off transcript is never sent: the recording is read, and the whole read is', async () => {
    setComposerDraft('c1', 'typed');
    const run = begin();
    run.frames(2);
    dictationSession.requestSend();
    transcribe.mockResolvedValue('the whole of it');
    run.settleWith({ kind: 'partial', text: 'half', reason: 'died' });
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith('c1', 'typed the whole of it', [], { held: true });
    expect(rows('c1')).toHaveLength(0);
  });

  it('a cut-off transcript whose recording cannot be read is not sent, and stays kept', async () => {
    const run = begin();
    run.frames(2);
    dictationSession.requestSend();
    transcribe.mockRejectedValue(new Error('offline'));
    run.settleWith({ kind: 'partial', text: 'half', reason: 'died' });
    await flush();
    expect(sent).not.toHaveBeenCalled();
    expect(session()).toBeNull();
    expect(unread()).toHaveLength(1);
    expect(unread()[0]!.row).toBeDefined();
  });

  it('a failed read keeps the Send pressed: the row stays, nothing is sent, and Try again sends it once', async () => {
    const run = begin();
    run.frames(2);
    dictationSession.requestSend();
    run.settleWith({
      kind: 'failed',
      reading: recording(),
      reason: 'timeout',
      cause: new Error('timeout'),
    });
    await flush();
    expect(sent).not.toHaveBeenCalled();
    expect(rows('c1')).toHaveLength(1);
    expect(session()).toBeNull();
    expect(unread()[0]!.row).toBe(rows('c1')[0]!.localId);
    transcribe.mockResolvedValue('all of it');
    unread()[0]!.retry();
    await flush();
    await flush();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith('c1', 'all of it', [], { held: true });
    expect(rows('c1')).toHaveLength(0);
    expect(session()).toBeNull();
    expect(unread()).toEqual([]);
  });

  it('a new dictation sets a kept recording aside: it starts at once and the recording stays on the device', async () => {
    const run = begin();
    const stopping = dictationSession.stop();
    run.settleWith({
      kind: 'failed',
      reading: recording(),
      reason: 'timeout',
      cause: new Error('timeout'),
    });
    await stopping;
    const before = toasts();
    const factory = vi.fn(() => ({ finish: async () => ({ kind: 'discarded' }) }));
    dictationSession.start({
      target: { key: 'c2', draft: false, label: 'Other' },
      chatId: 'c2',
      engine: 'whisper',
      tidy: false,
      editor: false,
      factory: factory as unknown as typeof dictationModule.startDictation,
    });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(session()!.target.key).toBe('c2');
    expect(session()!.phase).toBe('listening');
    expect(toasts()).toBe(before);
    expect(await recordings.store.list('a1')).toHaveLength(1);
  });

  it('Send pressed on a kept recording waits for its words and sends them once, however often it is pressed', async () => {
    const run = begin();
    run.frames(2);
    const stopping = dictationSession.stop();
    run.settleWith({
      kind: 'failed',
      reading: recording(),
      reason: 'timeout',
      cause: new Error('timeout'),
    });
    await stopping;
    let resolve!: (t: string) => void;
    transcribe.mockReturnValue(new Promise<string>((r) => (resolve = r)));
    dictationSession.requestSend('c1');
    dictationSession.requestSend('c1');
    await flush();
    expect(rows('c1')).toHaveLength(1);
    expect(sent).not.toHaveBeenCalled();
    resolve('the rest');
    await flush();
    await flush();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith('c1', 'the rest', [], { held: true });
  });

  it('discarding the kept recording takes the row away and sends nothing', async () => {
    const run = begin();
    dictationSession.requestSend();
    run.settleWith({
      kind: 'failed',
      reading: recording(),
      reason: 'timeout',
      cause: new Error('timeout'),
    });
    await flush();
    unread()[0]!.discard();
    expect(rows('c1')).toHaveLength(0);
    expect(unread()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  it('a message editor shows no transcribing row', () => {
    dictationSession.start({
      target: { key: 'edit:c1', draft: false, label: 'Chat' },
      chatId: 'c1',
      engine: 'whisper',
      tidy: false,
      editor: true,
      factory: (() => ({
        finish: () => new Promise(() => {}),
      })) as unknown as typeof dictationModule.startDictation,
    });
    dictationSession.requestSend();
    expect(rows('edit:c1')).toHaveLength(0);
    expect(session()?.sendAfter).toBe(true);
  });
});

describe('dictation session — retarget', () => {
  it('moves a draft’s dictation to the chat created from it, and leaves others alone', () => {
    begin('c1');
    dictationSession.retarget('draft-1', 'chat-9', 'X');
    expect(session()?.target.key).toBe('c1');
    dictationSession.cancel();
    begin('draft-1', true);
    dictationSession.retarget('draft-1', 'chat-9', 'Brand new');
    expect(session()?.target).toEqual({ key: 'chat-9', draft: false, label: 'Brand new' });
  });
});

describe('dictation session — a kept recording', () => {
  async function failed(): Promise<void> {
    const run = begin();
    run.frames(2);
    const stopping = dictationSession.stop();
    run.settleWith({
      kind: 'failed',
      reading: kept,
      reason: 'timeout',
      cause: new Error('timeout'),
    });
    await stopping;
  }
  const kept = recording();

  it('leaves the session, is kept for Try again, and Try again lands the words', async () => {
    await failed();
    expect(session()).toBeNull();
    expect(unread().map((r) => r.state)).toEqual([
      { kind: 'refused', sentence: 'Recording not read', detail: 'timeout' },
    ]);
    transcribe.mockResolvedValue('second try');
    unread()[0]!.retry();
    await flush();
    await flush();
    expect(getComposerDraft('c1')).toBe('second try');
    expect(unread()).toEqual([]);
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  it('a read that fails again is kept again and says why', async () => {
    await failed();
    transcribe.mockRejectedValueOnce(new Error('down'));
    unread()[0]!.retry();
    await flush();
    await flush();
    expect(unread().map((r) => r.state)).toEqual([
      { kind: 'refused', sentence: 'Recording not read', detail: 'down' },
    ]);
    expect(await recordings.store.list('a1')).toHaveLength(1);
  });

  it('a read that finds no speech says so and lets the recording go', async () => {
    await failed();
    transcribe.mockResolvedValueOnce('');
    unread()[0]!.retry();
    await flush();
    await flush();
    expect(session()).toBeNull();
    expect(useUiStore.getState().errors.at(-1)?.message).toBe('Nothing heard');
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  it('discarding it throws the recording away without landing anything', async () => {
    await failed();
    unread()[0]!.discard();
    await flush();
    expect(unread()).toEqual([]);
    expect(await recordings.store.list('a1')).toHaveLength(0);
    expect(getComposerDraft('c1')).toBe('');
  });
});

describe('dictation session — which composers are showing', () => {
  it('counts them per key and forgets a key once none is left', () => {
    const a = dictationSession.composerShown('c1');
    const b = dictationSession.composerShown('c1');
    a();
    expect(useDictationSessionStore.getState().shown).toEqual({ c1: 1 });
    b();
    expect(useDictationSessionStore.getState().shown).toEqual({});
  });

  it('release ends only the dictation into that key', () => {
    begin('c1');
    dictationSession.release('c2');
    expect(session()).not.toBeNull();
    dictationSession.release('c1');
    expect(session()).toBeNull();
  });
});
