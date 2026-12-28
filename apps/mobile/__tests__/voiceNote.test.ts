// Voice-note commit path (spec/07 § End-to-end voice transport — "Voice note",
// Mobile). These guard the two properties the vanished-note regression taught
// us to pin:
//
//   1) a mobile note commits via the UPLOAD path — `api.voiceNote(chatId, uri)`
//      — NOT a per-frame WSS PCM stream (the streaming rewrite silently dropped
//      notes because the production STT backend isn't streaming);
//   2) a note released BEFORE the mic was ready surfaces a loud error instead
//      of a silent no-op (NO FALLBACK).
//
// The microphone is the stand-in `startMicCapture` below: by default it delivers one second of audio as soon as it
// is started, the way the real one delivers frames. A note is recorded the way a dictation is (spec/07 § Nothing
// said is lost), so one killed while recording is kept on the phone and is never sent.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { micNeedsPrompt } from './testUtils/permissionPrompt';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useUiStore } from '../src/stores/uiStore';
import { recordings } from '../src/lib/recordings';
import {
  dictationSession,
  resumeRecordings,
  useDictationSessionStore,
} from '../src/lib/dictationSession';
import { useChatStore, useUnreadReads } from '@patch/client';
import * as Audio from 'expo-audio';

// Mock the REST surface with a spy for `voiceNote` so we can assert the upload
// call without opening a socket or hitting the network.
const { voiceNoteSpy, transcribeSpy } = vi.hoisted(() => ({
  voiceNoteSpy: vi.fn(),
  transcribeSpy: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: { voiceNote: voiceNoteSpy, voiceTranscribe: transcribeSpy },
}));

const { previewStop, previewHolder, micStart, micStop } = vi.hoisted(() => ({
  previewStop: vi.fn(),
  previewHolder: {
    onPartial: null as null | ((t: string) => void),
    onError: null as null | ((m: string) => void),
  },
  micStart: vi.fn(),
  micStop: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/lib/dictationPreview', () => ({
  startDictationPreview: (
    _c: string,
    onPartial: (t: string) => void,
    onError: (m: string) => void,
  ) => {
    previewHolder.onPartial = onPartial;
    previewHolder.onError = onError;
    return { push: vi.fn(), stop: previewStop };
  },
}));
vi.mock('../src/lib/voiceMic', () => ({ startMicCapture: micStart, stopMicCapture: micStop }));

import { startVoiceNote, endVoiceNote, MAX_NOTE_SECONDS } from '../src/lib/voiceNote';
import { toastText } from './helpers/errorTitle';

const ONE_SECOND = 16000;
const mic = { onFrame: (_p: Int16Array) => {}, onError: (_m: string) => {} };
beforeEach(async () => {
  micStart.mockReset();
  micStart.mockImplementation(
    async (onFrame: (pcm: Int16Array) => void, onError: (m: string) => void) => {
      mic.onFrame = onFrame;
      mic.onError = onError;
      onFrame(new Int16Array(ONE_SECOND).fill(5));
    },
  );
  micStop.mockReset();
  micStop.mockResolvedValue(undefined);
  transcribeSpy.mockReset();
  transcribeSpy.mockResolvedValue({ ok: true, transcript: 'words from a cut-off note' });
  useVoiceStore.setState({
    incomingCall: null,
    activeSession: null,
    voiceNoteChatId: null,
    voiceNoteState: 'idle',
    voiceNoteMode: 'tap',
    voiceNoteTranscript: '',
    callMuted: false,
    callError: null,
  });
  useUiStore.setState({ errors: [] });
  useDictationSessionStore.setState({ session: null });
  useUnreadReads.setState({ reads: {} });
  for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  // Flush any module-level recording left behind by a previous test so each
  // case starts with a clean recorder.
  await endVoiceNote(false);
  useVoiceStore.setState({ voiceNoteChatId: null, voiceNoteState: 'idle' });
  voiceNoteSpy.mockReset();
  voiceNoteSpy.mockResolvedValue({ ok: true, transcript: 'hello world' });
});

describe('voice note — upload path', () => {
  it('commits a held note via api.voiceNote(chatId, uri), NOT a WSS stream', async () => {
    startVoiceNote('c1', 'hold');
    expect(useVoiceStore.getState().voiceNoteState).toBe('recording');
    // Release-to-send: endVoiceNote awaits the in-flight prepare, stops the
    // recording, and uploads the captured clip.
    await endVoiceNote(true);

    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
    const [chatId, clip] = voiceNoteSpy.mock.calls[0] as [
      string,
      { name: string; source: { uri: string; mimeType: string } },
    ];
    expect(clip.name).toBe('voice-note.wav');
    expect(clip.source.mimeType).toBe('audio/wav');
    expect(chatId).toBe('c1');
    expect(clip.source.uri).toMatch(/^file:\/\//); // the WAV made from the kept recording
    // The overlay stays up showing the whole transcript (spec/15 § Voice
    // states) — it closes itself after a reading pause.
    expect(useVoiceStore.getState().voiceNoteChatId).toBe('c1');
    expect(useVoiceStore.getState().voiceNoteState).toBe('done');
    expect(useVoiceStore.getState().voiceNoteTranscript).toBe('hello world');
  });

  it('a note that transcribes to nothing says so and closes (never a silent close)', async () => {
    voiceNoteSpy.mockResolvedValueOnce({ ok: true, transcript: '   ' });
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);

    const errors = useUiStore.getState().errors.map((e) => toastText(e));
    expect(errors).toContain('Nothing heard');
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
    expect(useVoiceStore.getState().voiceNoteState).toBe('idle');
  });

  it('shows "sending" while the clip uploads, then the transcript', async () => {
    let resolveUpload!: (v: { ok: true; transcript: string }) => void;
    voiceNoteSpy.mockReturnValueOnce(
      new Promise((res) => {
        resolveUpload = res;
      }),
    );
    startVoiceNote('c1', 'hold');
    const done = endVoiceNote(true);
    await vi.waitFor(() => expect(voiceNoteSpy).toHaveBeenCalled());
    expect(useVoiceStore.getState().voiceNoteState).toBe('sending');
    resolveUpload({ ok: true, transcript: 'call the plumber' });
    await done;
    expect(useVoiceStore.getState().voiceNoteState).toBe('done');
    expect(useVoiceStore.getState().voiceNoteTranscript).toBe('call the plumber');
  });

  it('a second send while the first is still preparing neither errors nor closes the overlay', async () => {
    startVoiceNote('c1', 'hold');
    // Release-to-send and the overlay's Send land together, before the mic is ready.
    const first = endVoiceNote(true);
    const second = endVoiceNote(true);
    await Promise.all([first, second]);

    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useVoiceStore.getState().voiceNoteState).toBe('done');
    expect(useVoiceStore.getState().voiceNoteTranscript).toBe('hello world');
  });

  it('a Cancel that lands while a send is still waiting for the mic cancels it — nothing is uploaded', async () => {
    startVoiceNote('c1', 'hold');
    const sending = endVoiceNote(true);
    const cancelling = endVoiceNote(false);
    await Promise.all([sending, cancelling]);

    expect(voiceNoteSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useVoiceStore.getState().voiceNoteState).toBe('idle');
  });

  it('a newer note that replaced this one during the upload is left alone', async () => {
    let resolveUpload!: (v: { ok: true; transcript: string }) => void;
    voiceNoteSpy.mockReturnValueOnce(
      new Promise((res) => {
        resolveUpload = res;
      }),
    );
    startVoiceNote('c1', 'hold');
    const done = endVoiceNote(true);
    await vi.waitFor(() => expect(voiceNoteSpy).toHaveBeenCalled());
    // A second note starts on another chat while the first is uploading.
    useVoiceStore.getState().startVoiceNote('c2', 'tap');
    resolveUpload({ ok: true, transcript: 'first note' });
    await done;
    expect(useVoiceStore.getState().voiceNoteChatId).toBe('c2');
    expect(useVoiceStore.getState().voiceNoteState).toBe('recording');
    expect(useVoiceStore.getState().voiceNoteTranscript).toBe('');
  });

  it('surfaces the upload failure loudly (no silent swallow) and clears the overlay', async () => {
    voiceNoteSpy.mockRejectedValueOnce(new Error('server 500'));
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);

    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
    expect(useDictationSessionStore.getState().session).toBeNull();
    expect(Object.values(useUnreadReads.getState().reads).map((r) => r.state)).toEqual([
      { kind: 'refused', sentence: 'Recording not read', detail: 'server 500' },
    ]);
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });

  it('a stop failure on commit surfaces an error and never uploads', async () => {
    micStop.mockRejectedValueOnce(new Error('hardware went away'));
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    const errors = useUiStore.getState().errors.map((e) => toastText(e));
    expect(errors.some((m) => /recording failed: hardware went away/i.test(m))).toBe(true);
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });

  it('a note with no audio captured surfaces an error, never uploads, and keeps nothing', async () => {
    micStart.mockImplementationOnce(async () => undefined);
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    const errors = useUiStore.getState().errors.map((e) => toastText(e));
    expect(errors.some((m) => /nothing recorded/i.test(m))).toBe(true);
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
    expect(await recordings.store.list('a1')).toEqual([]);
  });

  it('a note too short to read says so and keeps nothing', async () => {
    micStart.mockImplementationOnce(async (onFrame: (pcm: Int16Array) => void) =>
      onFrame(new Int16Array(100)),
    );
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.map((e) => toastText(e))[0]).toMatch(/^Too short/);
    expect(await recordings.store.list('a1')).toEqual([]);
  });
});

describe('voice note — optimistic echo into the transcript (the bug fix)', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });

  it('echoes the transcribed turn into the chat timeline (the host streams back only the reply)', async () => {
    voiceNoteSpy.mockResolvedValueOnce({ ok: true, transcript: 'walk the dog at five' });
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    const echoed = tl.find(
      (e) => e.kind === 'message' && e.role === 'user' && e.content === 'walk the dog at five',
    );
    expect(echoed).toBeDefined();
    // Carries a localId so it can reconcile against the persisted [voice • mobile] copy.
    expect(echoed?.localId).toBeTruthy();
    // The upload returned 200 → rendered as delivered, not a perpetual "Sending…".
    expect(echoed?.deliveryPending).toBeFalsy();
  });

  it('does NOT echo an empty/whitespace-only transcript', async () => {
    voiceNoteSpy.mockResolvedValueOnce({ ok: true, transcript: '   ' });
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    expect(tl.some((e) => e.kind === 'message' && e.role === 'user')).toBe(false);
  });

  it('does NOT echo anything when the upload/transcription fails (no fallback)', async () => {
    voiceNoteSpy.mockRejectedValueOnce(new Error('server 500'));
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    expect(tl.some((e) => e.kind === 'message' && e.role === 'user')).toBe(false);
    expect(Object.values(useUnreadReads.getState().reads)).toHaveLength(1);
  });
});

describe('voice note — released before the mic was ready', () => {
  it('surfaces an error instead of a silent no-op, and never uploads', async () => {
    // Drive the overlay to a "recording" state via the STORE action directly —
    // this is the state after a gesture fires but BEFORE the async mic prepare
    // has captured a Recording. A commit here must not vanish silently.
    useVoiceStore.getState().startVoiceNote('c1', 'hold');
    expect(useVoiceStore.getState().voiceNoteState).toBe('recording');

    await endVoiceNote(true);

    // No recording was captured, so no upload happened...
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    // ...but the user was told (NO SILENT NO-OP).
    const errors = useUiStore.getState().errors.map((e) => e.message);
    expect(errors.some((m) => /nothing recorded/i.test(m))).toBe(true);
    // Overlay cleared.
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });

  it('a released-before-ready CANCEL (send=false) clears quietly with no error', async () => {
    useVoiceStore.getState().startVoiceNote('c1', 'hold');
    await endVoiceNote(false);
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toHaveLength(0);
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });
});

describe('startVoiceNote — background prepare chain', () => {
  it('a denied mic permission surfaces an error and clears the overlay', async () => {
    micNeedsPrompt();
    vi.spyOn(Audio, 'requestRecordingPermissionsAsync').mockResolvedValueOnce({ granted: false });
    startVoiceNote('c1', 'hold');
    await vi.waitFor(() =>
      expect(
        useUiStore
          .getState()
          .errors.some((e) => /recording failed: mic permission denied/i.test(toastText(e))),
      ).toBe(true),
    );
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });

  it('a note superseded (new gesture) while the permission prompt is open bails silently — no error, no clobber of the new note', async () => {
    let resolvePerm!: (p: { granted: boolean }) => void;
    micNeedsPrompt();
    vi.spyOn(Audio, 'requestRecordingPermissionsAsync').mockReturnValueOnce(
      new Promise((r) => {
        resolvePerm = r;
      }),
    );
    startVoiceNote('c1', 'hold'); // gen 1, stuck awaiting permission
    await vi.waitFor(() => expect(Audio.requestRecordingPermissionsAsync).toHaveBeenCalled());
    startVoiceNote('c2', 'tap'); // gen 2 — supersedes gen 1
    resolvePerm({ granted: true }); // gen 1's permission finally resolves, stale
    await new Promise((r) => setTimeout(r, 0));
    expect(useUiStore.getState().errors).toHaveLength(0);
    expect(useVoiceStore.getState().voiceNoteChatId).toBe('c2'); // untouched by the stale gen-1 continuation
  });

  it('a REJECTED prepare chain from an already-superseded note is swallowed, not surfaced', async () => {
    // Distinct from the case above: there the stale gen-1 continuation
    // resolved cleanly and hit its OWN early-return guard. Here gen-1's
    // chain actually THROWS (permission denied) after being superseded —
    // the `.catch()` handler's gen-check must still swallow it silently
    // rather than clobbering the newer note's state with a stale error.
    let resolvePerm!: (p: { granted: boolean }) => void;
    micNeedsPrompt();
    vi.spyOn(Audio, 'requestRecordingPermissionsAsync').mockReturnValueOnce(
      new Promise((r) => {
        resolvePerm = r;
      }),
    );
    vi.mocked(Audio.requestRecordingPermissionsAsync).mockResolvedValueOnce({ granted: false });
    startVoiceNote('c1', 'hold'); // gen 1
    await vi.waitFor(() => expect(Audio.requestRecordingPermissionsAsync).toHaveBeenCalled());
    startVoiceNote('c2', 'tap'); // gen 2 — supersedes gen 1
    resolvePerm({ granted: false }); // gen 1 rejects (mic permission denied), now stale
    // The current note (gen 2) asks after gen 1 has let go, and is denied too: exactly ONE error — gen 1's
    // stale rejection adds none.
    await vi.waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });

  it('never sets an audio mode, which leaves a speakerphone route registered', async () => {
    const spy = vi.spyOn(Audio, 'setAudioModeAsync');
    startVoiceNote('c1', 'hold');
    await vi.waitFor(() => expect(micStart).toHaveBeenCalled());
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('voice note — live words', () => {
  beforeEach(() => {
    micStart.mockClear();
    micStop.mockClear();
    previewStop.mockClear();
  });

  it('feeds interim words into the store while recording and closes the preview on send', async () => {
    startVoiceNote('c1', 'tap');
    await vi.waitFor(() => expect(micStart).toHaveBeenCalled());
    previewHolder.onPartial?.('walk the');
    expect(useVoiceStore.getState().voiceNotePartial).toBe('walk the');
    await endVoiceNote(true);
    expect(previewStop).toHaveBeenCalled();
    expect(micStop).toHaveBeenCalled();
    expect(useVoiceStore.getState().voiceNotePartial).toBe('');
    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
  });

  it('a preview failure is not shown, and the note still records and sends', async () => {
    startVoiceNote('c1', 'tap');
    await vi.waitFor(() => expect(micStart).toHaveBeenCalled());
    previewHolder.onError?.('socket closed');
    expect(useUiStore.getState().errors.some((e) => /socket closed/.test(JSON.stringify(e)))).toBe(
      false,
    );
    await endVoiceNote(true);
    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
  });
});

describe('voice note — kept on the phone until the server has it', () => {
  const kept = () => recordings.store.list('a1');
  const unread = () => Object.values(useUnreadReads.getState().reads);
  const kill = () => {
    useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
    useUnreadReads.setState({ reads: {} });
  };

  it('is gone once the server has it, and was sent under the id it was kept with', async () => {
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    expect(await kept()).toEqual([]);
    expect(voiceNoteSpy.mock.calls[0]![3]).toEqual(expect.any(String));
  });

  it('that failed stays, shown as waiting, and Retry sends it again under the same id', async () => {
    voiceNoteSpy.mockRejectedValueOnce(new Error('offline'));
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    expect(await kept()).toHaveLength(1);
    expect(useDictationSessionStore.getState().session).toBeNull();
    expect(unread().map((r) => r.state.kind)).toEqual(['refused']);
    unread()[0]!.retry();
    await vi.waitFor(async () => expect(await kept()).toEqual([]));
    const [first, second] = voiceNoteSpy.mock.calls;
    expect(second![3]).toBe(first![3]);
  });

  it('is taken up after a kill and sent under the same id', async () => {
    voiceNoteSpy.mockRejectedValueOnce(new Error('offline'));
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    const id = voiceNoteSpy.mock.calls[0]![3];
    kill();
    await resumeRecordings();
    await vi.waitFor(async () => expect(await kept()).toEqual([]));
    expect(voiceNoteSpy.mock.calls[1]![3]).toBe(id);
  });

  it('that is discarded is removed and not sent again', async () => {
    voiceNoteSpy.mockRejectedValueOnce(new Error('offline'));
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    unread()[0]!.discard();
    await vi.waitFor(async () => expect(await kept()).toEqual([]));
    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
  });

  it('cancelled while it is on its way lets the overlay go, and is sent again later under the same id', async () => {
    let release!: (v: { ok: true; transcript: string }) => void;
    voiceNoteSpy.mockReturnValueOnce(new Promise((res) => (release = res)));
    startVoiceNote('c1', 'hold');
    const ending = endVoiceNote(true);
    await vi.waitFor(() => expect(voiceNoteSpy).toHaveBeenCalled());
    useDictationSessionStore.setState({ session: null });
    release({ ok: true, transcript: 'late' });
    await ending;
    expect(useVoiceStore.getState().voiceNoteState).toBe('idle');
    expect(await kept()).toHaveLength(1);
    await resumeRecordings();
    await vi.waitFor(async () => expect(await kept()).toEqual([]));
    expect(voiceNoteSpy.mock.calls[1]![3]).toBe(voiceNoteSpy.mock.calls[0]![3]);
  });

  it('waits behind a running dictation, is said to be kept, and is sent when that ends', async () => {
    dictationSession.start({
      target: { key: 'c2', draft: false, label: 'Other' },
      chatId: 'c2',
      engine: 'whisper',
      tidy: false,
      editor: false,
      factory: (() => ({ finish: () => new Promise(() => undefined) })) as never,
    });
    startVoiceNote('c1', 'hold');
    await endVoiceNote(true);
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    expect(await kept()).toHaveLength(2);
    expect(useVoiceStore.getState().voiceNoteState).toBe('idle');
    expect(JSON.stringify(useUiStore.getState().errors.map((e) => toastText(e)))).toContain(
      'Not sent',
    );
    dictationSession.cancel();
    await vi.waitFor(async () => expect(await kept()).toEqual([]));
    expect(voiceNoteSpy).toHaveBeenCalledTimes(1);
  });

  describe('when the microphone fails or is replaced', () => {
    const cutOff = async (opened = true): Promise<void> => {
      // Stopped, let go of, the overlay closed, and the recording read like a cut-off dictation: its words wait, nothing is sent.
      if (opened) await vi.waitFor(() => expect(micStop).toHaveBeenCalled());
      await vi.waitFor(() => expect(useVoiceStore.getState().voiceNoteChatId).toBeNull());
      // A microphone that never opened recorded nothing, so there is nothing to read.
      if (opened) await vi.waitFor(() => expect(transcribeSpy).toHaveBeenCalled());
      expect(voiceNoteSpy).not.toHaveBeenCalled();
      await vi.waitFor(async () => expect(await kept()).toEqual([]));
    };

    it('an error from the microphone during the recording ends it like a cut-off dictation', async () => {
      startVoiceNote('c1', 'tap');
      await vi.waitFor(() => expect(micStart).toHaveBeenCalled());
      await vi.waitFor(async () => expect(await kept()).toHaveLength(1));
      mic.onError('mic died');
      await cutOff();
      expect(
        useUiStore.getState().errors.some((e) => /recording failed.*mic died/i.test(toastText(e))),
      ).toBe(true);
      // The next note starts cleanly: nothing of the failed one is left holding the recorder.
      micStart.mockClear();
      startVoiceNote('c1', 'tap');
      await vi.waitFor(() => expect(micStart).toHaveBeenCalled());
    });

    it('a microphone that will not open ends it the same way', async () => {
      micStart.mockRejectedValueOnce(new Error('no mic'));
      startVoiceNote('c1', 'tap');
      await cutOff(false);
      expect(useUiStore.getState().errors.some((e) => /no mic/i.test(toastText(e)))).toBe(true);
    });

    it('a note replaced while its microphone was opening lets it go before the new one opens', async () => {
      let opened!: () => void;
      micStart.mockImplementationOnce(
        () =>
          new Promise<void>((r) => {
            opened = r;
          }),
      );
      startVoiceNote('c1', 'tap');
      await vi.waitFor(() => expect(micStart).toHaveBeenCalledTimes(1));
      startVoiceNote('c2', 'tap');
      await new Promise((r) => setTimeout(r, 20));
      expect(micStart).toHaveBeenCalledTimes(1); // one microphone: the new note waits for the old to let go
      opened();
      await vi.waitFor(() => expect(micStart).toHaveBeenCalledTimes(2));
      expect(micStop).toHaveBeenCalledTimes(1);
      expect(micStop.mock.invocationCallOrder[0]).toBeLessThan(
        micStart.mock.invocationCallOrder[1]!,
      );
      const left = await kept();
      expect(left.map((m) => m.target.key)).toEqual(['c2']);
    });
  });

  it('a note that reaches the longest the server takes stops and is sent, and says so', async () => {
    startVoiceNote('c1', 'tap');
    await vi.waitFor(() => expect(micStart).toHaveBeenCalled());
    mic.onFrame(new Int16Array(MAX_NOTE_SECONDS * ONE_SECOND));
    await vi.waitFor(() => expect(voiceNoteSpy).toHaveBeenCalledTimes(1));
    expect(useUiStore.getState().errors.map((e) => toastText(e))[0]).toMatch(
      /^Note at its longest/,
    );
  });

  describe('killed while it is being recorded', () => {
    it('is kept on the phone as a recording nobody pressed Send on, and is not taken up while it is still being made', async () => {
      startVoiceNote('c1', 'tap');
      await vi.waitFor(async () => expect(await kept()).toHaveLength(1));
      const [meta] = await kept();
      expect(meta!.note).toBeUndefined();
      expect(meta!.sendAfter).toBe(false);
      await vi.waitFor(async () =>
        expect((await recordings.store.read(meta!.id)).length).toBe(ONE_SECOND),
      );
      await resumeRecordings();
      expect(useDictationSessionStore.getState().session).toBeNull();
      expect(voiceNoteSpy).not.toHaveBeenCalled();
    });

    it('what it leaves is read at the next launch like a cut-off dictation: its words wait, and nothing is sent', async () => {
      // Exactly what the note's recorder leaves on the phone (see the test above), with no one holding it.
      const meta = {
        id: 'killed-note',
        accountId: 'a1',
        startedAt: Date.now(),
        target: { key: 'c1', draft: false, label: 'Chat' },
        sendAfter: false,
        landed: false,
      };
      await recordings.store.create(meta);
      await recordings.store.append(meta.id, new Int16Array(ONE_SECOND).fill(5));
      await resumeRecordings();
      await vi.waitFor(() => expect(transcribeSpy).toHaveBeenCalled());
      expect(voiceNoteSpy).not.toHaveBeenCalled();
    });
  });
});
