// A dictation is kept on the phone as it is spoken, so a kill or an update does not lose it
// (spec/07 § Nothing said is lost). "Killing" the app is dropping the session's memory: the recordings
// stay where they are, as files do.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ApiError,
  getComposerDraft,
  hostReturned,
  useComposerDraftStore,
  useChatStore,
  useUnreadReads,
} from '@patch/client';
import { readingOf } from '@patch/wire/recording-pieces';
import { useUiStore } from '../src/stores/uiStore';
import { __clearAllMmkv } from './stubs/mmkv';
import type * as dictationModule from '../src/lib/dictation';
import { recordings } from '../src/lib/recordings';
import { api } from '../src/api/rest';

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
const kill = () => {
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useUnreadReads.setState({ reads: {} });
};
const frame = (v: number) => new Int16Array(16000).fill(v);

/** Start a dictation on a fake engine that feeds `seconds` of audio, each second holding its own number. */
function dictate(seconds: number, target = { key: 'c1', draft: false, label: 'Chat' }) {
  let onFrame!: (pcm: Int16Array) => void;
  let onError!: (f: string) => void;
  let resolve!: (o: dictationModule.DictationOutcome) => void;
  const done = new Promise<dictationModule.DictationOutcome>((r) => (resolve = r));
  dictationSession.start({
    target,
    chatId: target.key,
    engine: 'whisper',
    tidy: false,
    editor: false,
    factory: ((
      _c: string,
      _p: unknown,
      e: typeof onError,
      _pe: unknown,
      o: { onFrame: typeof onFrame },
    ) => {
      onFrame = o.onFrame;
      onError = e;
      return { finish: () => done };
    }) as unknown as typeof dictationModule.startDictation,
  });
  for (let i = 1; i <= seconds; i++) onFrame(frame(i));
  return { settleWith: resolve, fail: (m: string) => onError(m) };
}

beforeEach(async () => {
  __clearAllMmkv();
  kill();
  useComposerDraftStore.getState()._reset();
  useChatStore.getState()._reset();
  useUnreadReads.setState({ reads: {} });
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
      cause: new Error('offline'),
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

  it('a new dictation sets a waiting recording aside, and the waiting one is taken up, in order, when it ends', async () => {
    dictate(2);
    await flush();
    kill();
    // The first recording waits on a link that is not there.
    transcribe.mockReturnValue(new Promise(() => undefined));
    await resumeRecordings();
    const waiting = session()!.id;
    expect(session()!.phase).toBe('transcribing');
    const run = dictate(2, { key: 'c2', draft: false, label: 'Other' });
    expect(session()!.id).not.toBe(waiting);
    expect(session()!.phase).toBe('listening');
    await flush();
    expect(await recordings.store.list('a1')).toHaveLength(2);
    transcribe.mockReset();
    transcribe.mockResolvedValue('the waiting words');
    const stopping = dictationSession.stop();
    run.settleWith({ kind: 'text', text: 'new words' });
    await stopping;
    await flush();
    expect(getComposerDraft('c2')).toBe('new words');
    expect(getComposerDraft('c1')).toBe('the waiting words');
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  describe('the audio goes only when its words landed, the person discards it, or it held no speech', () => {
    const endings: Array<[string, (run: ReturnType<typeof dictate>) => void]> = [
      ['the engine fails', (run) => run.fail('the recogniser died')],
      ['finish throws', (run) => run.settleWith(Promise.reject(new Error('it threw')) as never)],
      [
        'the engine hands back only part',
        (run) => run.settleWith({ kind: 'partial', text: 'half', reason: 'died' }),
      ],
      ['finish reports discarded', (run) => run.settleWith({ kind: 'discarded' })],
    ];
    for (const [name, end] of endings) {
      it(`${name}: what the device has is read, and the audio stays until those words land`, async () => {
        const run = dictate(4);
        let answer!: (t: string) => void;
        transcribe.mockReturnValue(new Promise<string>((r) => (answer = r)));
        void dictationSession.stop();
        end(run);
        await flush();
        expect(transcribe).toHaveBeenCalledTimes(1);
        expect((transcribe.mock.calls[0]![0] as ReturnType<typeof readingOf>).pcm.length).toBe(
          4 * 16000,
        );
        expect(await recordings.store.list('a1')).toHaveLength(1);
        answer('all four seconds');
        await flush();
        expect(getComposerDraft('c1')).toBe('all four seconds');
        expect(await recordings.store.list('a1')).toHaveLength(0);
      });

      it(`${name}: a read that fails keeps it, with Try again`, async () => {
        const run = dictate(4);
        transcribe.mockRejectedValue(new Error('offline'));
        void dictationSession.stop();
        end(run);
        await flush();
        expect(session()).toMatchObject({ phase: 'error', error: 'Host refused' });
        expect(await recordings.store.list('a1')).toHaveLength(1);
        transcribe.mockResolvedValue('later');
        await dictationSession.retry();
        await flush();
        expect(getComposerDraft('c1')).toBe('later');
        expect(await recordings.store.list('a1')).toHaveLength(0);
      });
    }

    it('a read that holds no speech is said, and then the audio goes', async () => {
      const run = dictate(4);
      void dictationSession.stop();
      run.settleWith({ kind: 'no-speech' });
      await flush();
      expect(useUiStore.getState().errors.at(-1)?.message).toBe('Nothing heard');
      expect(await recordings.store.list('a1')).toHaveLength(0);
    });

    it('a recording left from the last launch with no speech in it is said, not removed silently', async () => {
      dictate(1);
      await flush();
      kill();
      transcribe.mockResolvedValue('');
      await resumeRecordings();
      await flush();
      expect(useUiStore.getState().errors.at(-1)?.message).toBe('Nothing heard');
      expect(await recordings.store.list('a1')).toHaveLength(0);
    });
  });

  it('a voice note taken up at launch with no words in it is said, though no overlay is open', async () => {
    const note = vi
      .spyOn(api, 'voiceNote')
      .mockResolvedValue({ ok: true, transcript: '', text: '' });
    await recordings.store.create({
      id: 'n0',
      accountId: 'a1',
      startedAt: Date.now(),
      target: { key: 'c1', draft: false, label: 'Voice note' },
      sendAfter: false,
      landed: false,
      note: { localId: 'note-n0', chatId: 'c1', prefix: '', format: 'm4a', bytes: 4 },
    });
    await recordings.store.append('n0', new Int16Array(2));
    await resumeRecordings();
    await flush();
    expect(note).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors.at(-1)?.message).toBe('Nothing heard');
    expect(await recordings.store.list('a1')).toHaveLength(0);
    note.mockRestore();
  });

  it('words are landed before the audio is let go: when they cannot land, the audio is kept and not marked', async () => {
    const run = dictate(3, { key: 'draft-gone', draft: true, label: 'New chat' });
    const stopping = dictationSession.stop();
    run.settleWith({ kind: 'text', text: 'words with nowhere to go' });
    await stopping;
    await flush();
    const [kept] = await recordings.store.list('a1');
    expect(kept).toMatchObject({ landed: false });
    expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
  });

  it('a waiting recording is taken up when the dictation that held the microphone ends', async () => {
    const waiting = {
      id: 'old',
      accountId: 'a1',
      startedAt: 1,
      target: { key: 'c2', draft: false, label: 'Other' },
      sendAfter: false,
      landed: false,
    };
    await recordings.store.create(waiting);
    await recordings.store.append('old', frame(9));
    await recordings.store.append('old', frame(9));
    const run = dictate(2);
    await resumeRecordings();
    expect(transcribe).not.toHaveBeenCalled();
    transcribe.mockResolvedValue('from the old one');
    const stopping = dictationSession.stop();
    run.settleWith({ kind: 'text', text: 'new words' });
    await stopping;
    await flush();
    expect(getComposerDraft('c1')).toBe('new words');
    expect(getComposerDraft('c2')).toBe('from the old one');
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  describe('a delete that keeps failing stops the chain', () => {
    afterEach(() => vi.restoreAllMocks());

    it('a recording that held no speech is read once, not again after every failed removal', async () => {
      vi.spyOn(recordings.store, 'remove').mockRejectedValue(new Error('disk says no'));
      transcribe.mockResolvedValue('');
      const run = dictate(3);
      void dictationSession.stop();
      run.settleWith({ kind: 'discarded' });
      await flush();
      await flush();
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
    });

    it('a landed recording whose audio cannot be removed does not recurse', async () => {
      const remove = vi.spyOn(recordings.store, 'remove').mockRejectedValue(new Error('no'));
      const run = dictate(2);
      const stopping = dictationSession.stop();
      run.settleWith({ kind: 'text', text: 'hello' });
      await stopping;
      await flush();
      await resumeRecordings();
      await flush();
      expect(getComposerDraft('c1')).toBe('hello');
      expect(remove.mock.calls.length).toBeLessThanOrEqual(3);
    });
  });
});

describe('a kept recording whose read fails', () => {
  const offline = () =>
    new ApiError(503, 'host_offline: The host is offline', { error: 'host_offline' });
  const unread = () => Object.values(useUnreadReads.getState().reads);
  const keepOne = async (key: string): Promise<void> => {
    dictate(3, { key, draft: false, label: key });
    await flush();
    kill();
  };
  beforeEach(() => {
    useChatStore.setState({ chats: { c1: { hostId: 'h1' }, c2: { hostId: 'h2' } } } as never);
  });

  it('waits for its host when the host leaves, says no raw code, and carries on when the host returns', async () => {
    await keepOne('c1');
    transcribe.mockRejectedValueOnce(offline());
    await resumeRecordings();
    await flush();
    expect(session()).toMatchObject({ phase: 'error', error: 'Waiting for the host' });
    expect(JSON.stringify(session())).not.toContain('host_offline');
    expect(JSON.stringify(useUiStore.getState().errors)).not.toContain('host_offline');
    expect(await recordings.store.list('a1')).toHaveLength(1);
    transcribe.mockResolvedValue('back again');
    hostReturned.emit('h1');
    await flush();
    expect(getComposerDraft('c1')).toBe('back again');
    expect(await recordings.store.list('a1')).toHaveLength(0);
    expect(session()).toBeNull();
  });

  it('a refusal is a plain sentence kept with Retry and Discard, and the recording stays', async () => {
    await keepOne('c1');
    transcribe.mockRejectedValueOnce(
      new ApiError(400, 'bad_audio: could not decode', {
        error: 'bad_audio',
        message: 'could not decode',
      }),
    );
    await resumeRecordings();
    await flush();
    expect(session()?.phase).toBe('error');
    expect(session()?.error).not.toContain('bad_audio');
    expect(await recordings.store.list('a1')).toHaveLength(1);
    transcribe.mockResolvedValue('second try');
    await dictationSession.retry();
    await flush();
    expect(getComposerDraft('c1')).toBe('second try');
    expect(await recordings.store.list('a1')).toHaveLength(0);
  });

  it('Discard throws the kept recording away', async () => {
    await keepOne('c1');
    await keepOne('c2');
    transcribe.mockRejectedValue(new Error('disk gone'));
    await resumeRecordings();
    await flush();
    const [read] = unread();
    expect(read).toBeDefined();
    read!.discard();
    await flush();
    expect(unread()).toEqual([]);
  });

  it('two recordings waiting for different hosts: neither holds up the other, and each goes when its own host is back', async () => {
    await keepOne('c1');
    await keepOne('c2');
    transcribe.mockRejectedValue(offline());
    await resumeRecordings();
    await flush();
    expect(unread().map((r) => r.hostId)).toEqual(['h1']);
    expect(session()).toMatchObject({ phase: 'error', error: 'Waiting for the host' });
    transcribe.mockReset();
    transcribe.mockResolvedValue('for two');
    hostReturned.emit('h2');
    await flush();
    expect(getComposerDraft('c2')).toBe('for two');
    expect(getComposerDraft('c1')).toBe('');
    expect(unread().map((r) => r.hostId)).toEqual(['h1']);
    hostReturned.emit('h1');
    await flush();
    expect(getComposerDraft('c1')).toBe('for two');
  });
});
