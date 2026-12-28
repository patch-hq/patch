import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  watchHostReturns,
  useUnreadReads,
  startRecordingLog,
  usePresenceStore,
  useComposerDraftStore,
  useNewChatDraftStore,
} from '@patch/client';
import { recordings } from './recordings.js';
import { resumeRecordings } from './resumeRecordings.js';
import { holdRecording } from './recordingLock.js';
import { useUiStore } from '../stores/uiStore.js';
import { bytesToSamples, outbox } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { resetOutbox } from './outbox.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';

const transcribe = vi.hoisted(() => vi.fn());
const voiceNote = vi.hoisted(() => vi.fn());
vi.mock('../api/rest.js', () => ({ api: { voiceTranscribe: transcribe, voiceNote } }));
// The outbox was loaded with the real api before this file's mock, so its hook check is spied on there.
const checkHooks = vi.fn();

const target = { kind: 'composer' as const, id: 'c1', label: 'Chat' };
const second = new Int16Array(16000).fill(7);

async function record(id: string, accountId = 'a1', extra = {}) {
  const log = startRecordingLog(
    recordings.store,
    { id, accountId, startedAt: Date.now(), target, sendAfter: false, landed: false, ...extra },
    (e) => {
      throw e;
    },
  );
  log.write(second);
  log.write(second);
  await log.end();
}

describe('a recording on the device when the page opens', () => {
  beforeEach(async () => {
    usePresenceStore.setState({ accountId: 'a1' });
    useComposerDraftStore.getState().setDraft('c1', '');
    useDictationSessionStore.setState({ session: null });
    useUnreadReads.setState({ reads: {} });
    transcribe.mockReset();
    for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  });

  it('is read, lands its words once in the chat it was dictated into, and is removed', async () => {
    await record('r1');
    transcribe.mockResolvedValue({ transcript: ' hello there ' });
    await resumeRecordings();
    expect(useComposerDraftStore.getState().get('c1')).toBe('hello there');
    expect(await recordings.store.list('a1')).toEqual([]);
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it('only has its audio removed when its words had already landed', async () => {
    await record('r1', 'a1', { landed: true });
    await resumeRecordings();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a1')).toEqual([]);
  });

  it("leaves another account's recording alone", async () => {
    await record('r1', 'a2');
    await resumeRecordings();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a2')).toHaveLength(1);
    await recordings.store.remove('r1');
  });

  it('leaves a recording another page is still making or reading, and takes it up once that page is gone', async () => {
    await record('r1');
    const other = await holdRecording('r1');
    expect(other).not.toBeNull();
    await resumeRecordings();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a1')).toHaveLength(1);
    // The other page dies: the browser lets go of its lock.
    other!();
    transcribe.mockResolvedValue({ transcript: 'now free' });
    await resumeRecordings();
    expect(useComposerDraftStore.getState().get('c1')).toBe('now free');
    expect(await recordings.store.list('a1')).toEqual([]);
  });

  it('takes the next recording when the oldest is held elsewhere', async () => {
    await record('r1');
    await record('r2');
    await holdRecording('r1');
    transcribe.mockResolvedValue({ transcript: 'second' });
    await resumeRecordings();
    expect((await recordings.store.list('a1')).map((m) => m.id)).toEqual(['r1']);
    expect(useComposerDraftStore.getState().get('c1')).toBe('second');
  });

  it('two pages opening at once do not both read one recording', async () => {
    await record('r1');
    transcribe.mockResolvedValue({ transcript: 'once' });
    await Promise.all([resumeRecordings(), resumeRecordings()]);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(useComposerDraftStore.getState().get('c1')).toBe('once');
  });

  it('lets go of its lock when a read fails, so Retry or another page can take it up', async () => {
    await record('r1');
    transcribe.mockRejectedValue(new Error('offline'));
    await resumeRecordings();
    const lock = await holdRecording('r1');
    expect(lock).not.toBeNull();
    lock!();
  });

  it('words whose new-chat draft is gone are kept in a new draft of their own, not only in a notice', async () => {
    const lost = { kind: 'composer' as const, id: 'new', label: 'New chat', draftId: 'draft-gone' };
    const log = startRecordingLog(
      recordings.store,
      { id: 'r1', accountId: 'a1', startedAt: 1, target: lost, sendAfter: false, landed: false },
      (e) => {
        throw e;
      },
    );
    log.write(second);
    await log.end();
    transcribe.mockResolvedValue({ transcript: 'buy oat milk' });
    await resumeRecordings();
    const drafts = Object.values(useNewChatDraftStore.getState().drafts);
    expect(drafts.map((d) => d.text)).toContain('buy oat milk');
    expect(await recordings.store.list('a1')).toEqual([]);
  });

  it('a recording that holds no speech is said, not removed silently', async () => {
    await record('r1');
    transcribe.mockResolvedValue({ transcript: '  ' });
    await resumeRecordings();
    expect(useUiStore.getState().errors.some((e) => e.message === 'Nothing heard')).toBe(true);
    expect(await recordings.store.list('a1')).toEqual([]);
  });

  describe('a failure in taking it up', () => {
    it('a read of the store that throws is said once, lets the lock go, and is not taken up again', async () => {
      await record('f1');
      const read = vi.spyOn(recordings.store, 'read').mockRejectedValue(new Error('store gone'));
      await resumeRecordings();
      await resumeRecordings();
      expect(read).toHaveBeenCalledTimes(1);
      expect(useDictationSessionStore.getState().session).toBeNull();
      expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
      const release = await holdRecording('f1');
      expect(release).not.toBeNull();
      release?.();
      read.mockRestore();
    });

    it('words that landed but could not be marked are not landed again in this page, and the session ends', async () => {
      await record('f2');
      transcribe.mockResolvedValue({ transcript: 'once only' });
      const patch = vi.spyOn(recordings.store, 'patch').mockRejectedValue(new Error('no write'));
      await resumeRecordings();
      expect(useComposerDraftStore.getState().get('c1')).toBe('once only');
      expect(useDictationSessionStore.getState().session).toBeNull();
      await resumeRecordings();
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(useComposerDraftStore.getState().get('c1')).toBe('once only');
      const release = await holdRecording('f2');
      expect(release).not.toBeNull();
      release?.();
      patch.mockRestore();
    });

    it('a removal that fails is said and the recording is not read again by this page', async () => {
      await record('f3');
      transcribe.mockResolvedValue({ transcript: '' });
      const remove = vi.spyOn(recordings.store, 'remove').mockRejectedValue(new Error('no delete'));
      await resumeRecordings();
      await resumeRecordings();
      expect(transcribe).toHaveBeenCalledTimes(1);
      remove.mockRestore();
    });
  });

  describe('a Send pressed before the page went', () => {
    beforeEach(async () => {
      checkHooks.mockReset();
      const real = await vi.importActual<typeof import('../api/rest.js')>('../api/rest.js');
      vi.spyOn(real.api, 'checkHooks').mockImplementation(checkHooks as never);
      resetOutbox();
    });

    it('sends what landed as a held turn the hooks check, and clears the draft', async () => {
      await record('s1', 'a1', { sendAfter: true });
      transcribe.mockResolvedValue({ transcript: 'send me' });
      checkHooks.mockResolvedValue({ decision: 'allow', results: [] });
      await resumeRecordings();
      await vi.waitFor(() => expect(checkHooks).toHaveBeenCalledWith('c1', 'send me', []));
      expect(useComposerDraftStore.getState().get('c1')).toBe('');
      expect(outbox.turns().map((t) => t.text)).toEqual(['send me']);
      expect(await recordings.store.list('a1')).toEqual([]);
    });

    it('a hook that blocks it leaves it held in the transcript, said once', async () => {
      await record('s2', 'a1', { sendAfter: true });
      transcribe.mockResolvedValue({ transcript: 'blocked words' });
      checkHooks.mockResolvedValue({
        decision: 'block',
        results: [{ decision: 'block', analysis: 'no' }],
      });
      await resumeRecordings();
      await vi.waitFor(() => expect(outbox.turns()[0]?.failure?.stage).toBe('blocked'));
    });

    it('words with nowhere to go but a new draft are not sent', async () => {
      await record('s3', 'a1', {
        sendAfter: true,
        target: { kind: 'composer', id: 'new', draftId: 'gone', label: 'New chat' },
      });
      transcribe.mockResolvedValue({ transcript: 'lost words' });
      await resumeRecordings();
      expect(outbox.turns()).toEqual([]);
      expect(checkHooks).not.toHaveBeenCalled();
    });

    it('a new-chat draft that is still there is not sent either, and says so', async () => {
      const draftId = useNewChatDraftStore.getState().create();
      await record('s4', 'a1', {
        sendAfter: true,
        target: { kind: 'composer', id: 'new', draftId, label: 'New chat' },
      });
      transcribe.mockResolvedValue({ transcript: 'kept words' });
      await resumeRecordings();
      expect(outbox.turns()).toEqual([]);
      expect(useUiStore.getState().errors.some((e) => /new-chat draft/.test(e.detail ?? ''))).toBe(
        true,
      );
    });
  });

  describe('a voice note kept on the device', () => {
    const clip = Uint8Array.of(1, 2, 3, 4, 5);
    const keepNote = async (id: string): Promise<void> => {
      await recordings.store.create({
        id,
        accountId: 'a1',
        startedAt: Date.now(),
        target: { kind: 'composer', id: 'c1', label: 'Voice note' },
        sendAfter: false,
        landed: false,
        note: {
          localId: `note-${id}`,
          chatId: 'c1',
          prefix: 'typed',
          format: 'wav',
          bytes: clip.length,
        },
      });
      await recordings.store.append(id, bytesToSamples(clip));
    };
    beforeEach(() => voiceNote.mockReset());

    it('is sent after a kill with its own id and typed words, and is gone once the server has it', async () => {
      await keepNote('n1');
      voiceNote.mockResolvedValue({ ok: true, transcript: 'hi', text: 'typed hi' });
      await resumeRecordings();
      expect(voiceNote).toHaveBeenCalledTimes(1);
      const [chat, audio, prefix, localId] = voiceNote.mock.calls[0]!;
      expect([chat, prefix, localId]).toEqual(['c1', 'typed', 'note-n1']);
      expect([...new Uint8Array(await (audio.source as Blob).arrayBuffer())]).toEqual([...clip]);
      expect(await recordings.store.list('a1')).toEqual([]);
      expect(useComposerDraftStore.getState().get('c1')).toBe('');
      expect(transcribe).not.toHaveBeenCalled();
    });

    it('with no words in it is said once the server has answered, not removed silently', async () => {
      await keepNote('n0');
      useUiStore.setState({ errors: [] });
      voiceNote.mockResolvedValue({ ok: true, transcript: '', text: '' });
      await resumeRecordings();
      expect(useUiStore.getState().errors.at(-1)?.message).toBe('Nothing heard');
      expect(await recordings.store.list('a1')).toEqual([]);
    });

    it('that fails waits with Retry and Discard, is sent again under the same id, and is kept until then', async () => {
      await keepNote('n2');
      voiceNote.mockRejectedValueOnce(new Error('offline'));
      await resumeRecordings();
      const [waiting] = Object.values(useUnreadReads.getState().reads);
      expect(waiting!.state.kind).toBe('refused');
      expect(await recordings.store.list('a1')).toHaveLength(1);
      voiceNote.mockResolvedValue({ ok: true, transcript: 'hi', text: 'typed hi' });
      waiting!.retry();
      await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
      expect(voiceNote.mock.calls.map((c) => c[3])).toEqual(['note-n2', 'note-n2']);
    });

    it('that is discarded gives the typed words back and sends nothing', async () => {
      await keepNote('n3');
      voiceNote.mockRejectedValueOnce(new Error('offline'));
      await resumeRecordings();
      Object.values(useUnreadReads.getState().reads)[0]!.discard();
      await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
      expect(useVoiceStore.getState().composerRestore).toEqual({ chatId: 'c1', text: 'typed' });
      expect(voiceNote).toHaveBeenCalledTimes(1);
    });
  });
});

const hostRow = (hostId: string, online: boolean) => ({ hostId, online, accounts: [] }) as never;

describe('a recording whose read fails', () => {
  const offline = () =>
    new ApiError(503, 'host_offline: The host is offline', { error: 'host_offline' });
  const unread = () => Object.values(useUnreadReads.getState().reads);
  beforeEach(async () => {
    usePresenceStore.setState({ accountId: 'a1' });
    useComposerDraftStore.getState().setDraft('c1', '');
    useComposerDraftStore.getState().setDraft('c2', '');
    watchHostReturns();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHosts([hostRow('h1', false), hostRow('h2', false)]);
    useDictationSessionStore.setState({ session: null });
    useUnreadReads.setState({ reads: {} });
    transcribe.mockReset();
    for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  });

  it('waits for a host when no host is left to read it, says no raw code, and carries on when one returns', async () => {
    await record('r1');
    transcribe.mockRejectedValueOnce(offline());
    await resumeRecordings();
    expect(useDictationSessionStore.getState().session).toBeNull();
    expect(unread().map((r) => [r.id, r.state.kind])).toEqual([['r1', 'waiting']]);
    expect(JSON.stringify(useUiStore.getState().errors)).not.toContain('host_offline');
    expect(await recordings.store.list('a1')).toHaveLength(1);
    transcribe.mockResolvedValue({ transcript: 'back again' });
    usePresenceStore.getState().setHostOnline('h2', true);
    await vi.waitFor(() => expect(useComposerDraftStore.getState().get('c1')).toBe('back again'));
    await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
    expect(unread()).toEqual([]);
  });

  it('a refusal is a plain sentence kept with Retry and Discard, and the recording stays', async () => {
    await record('r1');
    transcribe.mockRejectedValueOnce(
      new ApiError(400, 'bad_audio: could not decode', {
        error: 'bad_audio',
        message: 'could not decode',
      }),
    );
    await resumeRecordings();
    const [read] = unread();
    expect(read!.state.kind).toBe('refused');
    expect(read!.state).toEqual({
      kind: 'refused',
      sentence: 'Recording not read',
      detail: 'bad_audio: could not decode',
    });
    expect(await recordings.store.list('a1')).toHaveLength(1);
    transcribe.mockResolvedValue({ transcript: 'second try' });
    read!.retry();
    await vi.waitFor(() => expect(useComposerDraftStore.getState().get('c1')).toBe('second try'));
    await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
  });

  it('Discard throws the kept recording away', async () => {
    await record('r1');
    transcribe.mockRejectedValueOnce(new Error('disk gone'));
    await resumeRecordings();
    unread()[0]!.discard();
    await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
    expect(unread()).toEqual([]);
  });

  it('two recordings waiting: neither holds up the other, and both go when a host is there', async () => {
    await record('r1');
    await record('r2', 'a1', { target: { kind: 'composer', id: 'c2', label: 'Other' } });
    transcribe.mockRejectedValue(offline());
    await resumeRecordings();
    expect(
      unread()
        .map((r) => r.id)
        .sort(),
    ).toEqual(['r1', 'r2']);
    transcribe.mockReset();
    transcribe.mockResolvedValue({ transcript: 'for two' });
    usePresenceStore.getState().setHostOnline('h1', true);
    await vi.waitFor(() => expect(useComposerDraftStore.getState().get('c2')).toBe('for two'));
    await vi.waitFor(() => expect(useComposerDraftStore.getState().get('c1')).toBe('for two'));
    await vi.waitFor(() => expect(unread()).toEqual([]));
  });

  it('the device link is down when the host returns: it carries on once the device is back', async () => {
    await record('r1');
    transcribe.mockRejectedValueOnce(offline());
    await resumeRecordings();
    expect(unread().map((r) => r.state.kind)).toEqual(['waiting']);
    transcribe.mockResolvedValue({ transcript: 'after the gap' });
    const presence = usePresenceStore.getState();
    // The link drops, the host comes back unseen, and the greeting that follows the reconnect is the first word of it.
    presence.setConnection('reconnecting');
    presence.setHosts([hostRow('h1', true), hostRow('h2', false)]);
    presence.setConnection('connected');
    await vi.waitFor(() =>
      expect(useComposerDraftStore.getState().get('c1')).toBe('after the gap'),
    );
    await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
  });
});
