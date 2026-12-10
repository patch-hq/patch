// G5 — surface-side voice gesture + lifecycle logic (spec/07 ## Voice-input
// modes / ## Barge-in / ## Focus-follow).
//
// NOTES (mode 1) use the RECORD-AND-UPLOAD path (D1): startVoiceNote records the
// mic locally, sendVoiceNote uploads the clip to POST /api/voice/note and echoes
// the transcript the HTTP response returns. Tests inject a fake recorder factory
// + stub `api.voiceNote`, so no real audio/network is touched.
//
// CALLS (modes 2 & 3) still use the streaming audio session (lib/audioSession),
// stubbed via the audio-opener seam.

import { callEnds } from '../lib/callEnds.js';
import { setActiveWs } from '../api/ws.js';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { playCallSound, syncCallSoundLoop } from '../lib/callSound.js';

/** Whether the last sync left `name` looping. */
function looping(name: string): boolean {
  const calls = vi.mocked(syncCallSoundLoop).mock.calls.filter((c) => c[0] === name);
  return calls.length > 0 && calls[calls.length - 1]![1];
}
vi.mock('../lib/callSound.js', () => ({
  playCallSound: vi.fn(),
  syncCallSoundLoop: vi.fn(),
}));
vi.mock('../lib/direct/directCall.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/direct/directCall.js')>()),
  startDirectCall: vi.fn(async () => {}),
}));

import {
  __setAudioOpenerForTests,
  __setRecorderFactoryForTests,
  __setPreviewFactoryForTests,
  startVoiceNote,
  sendVoiceNote,
  cancelVoiceNote,
  promoteNoteToToggle,
  releaseVoiceNoteHold,
  TAP_THRESHOLD_MS,
  startVoiceCall,
  startCall,
  toggleCallMute,
  endVoiceCall,
} from '../lib/voiceController.js';
import { CALL_RESUME_DELAYS_MS } from '@patch/wire/call-line';
import { CALL_RESUME_WINDOW_MS } from '@patch/wire/audio';
import { useVoiceStore } from '../stores/voiceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { startDirectCall } from '../lib/direct/directCall.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { api } from '../api/rest.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { DictationPreviewCallbacks } from '../lib/dictationPreview.js';
import type {
  AudioSession,
  AudioSessionCallbacks,
  OpenAudioSessionOpts,
} from '../lib/audioSession.js';
import { toastText } from './helpers/errorTitle.js';

// --- call (audio-session) stub -------------------------------------------
let lastCallbacks: AudioSessionCallbacks | null = null;
let endSpy: ReturnType<typeof vi.fn>;
let muteSpy: ReturnType<typeof vi.fn>;
const sendSpy = vi.fn((_frame: unknown) => true);

function stubOpener(opts: OpenAudioSessionOpts): Promise<AudioSession> {
  lastCallbacks = opts.callbacks;
  // As the real opener does once its token is minted.
  opts.callbacks.onSessionId?.('sess-1');
  let muted = false;
  return Promise.resolve({
    sessionId: 'sess-1',
    chatId: opts.chatId,
    setMuted: (m: boolean) => {
      muted = m;
      muteSpy(m);
    },
    finishDictation: () => {},
    isMuted: () => muted,
    send: sendSpy,
    setSessionMode: () => {},
    speak: () => {},
    sendPcm: () => {},
    end: (reason?: string) => endSpy(reason),
  });
}

// --- note (recorder) stub -------------------------------------------------
let recStopSpy: ReturnType<typeof vi.fn>;
let recCancelSpy: ReturnType<typeof vi.fn>;
let lastLevelCb: ((l: number) => void) | null = null;
let voiceNoteSpy: MockInstance<typeof api.voiceNote>;

// --- note live-transcript (preview) stub ------------------------------------
let previewCbs: DictationPreviewCallbacks | null = null;
let previewStopSpy: ReturnType<typeof vi.fn>;
let previewPushSpy: ReturnType<typeof vi.fn>;
let recPcmCb: ((pcm: Int16Array) => void) | null = null;

function stubRecording(): VoiceRecording {
  return {
    onLevel: (cb) => {
      lastLevelCb = cb;
    },
    onPcm: (cb) => {
      recPcmCb = cb;
    },
    stop: async () => {
      recStopSpy();
      return new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' });
    },
    cancel: () => recCancelSpy(),
  };
}

describe('voiceController', () => {
  beforeEach(() => {
    endSpy = vi.fn();
    muteSpy = vi.fn();
    recStopSpy = vi.fn();
    recCancelSpy = vi.fn();
    lastCallbacks = null;
    lastLevelCb = null;
    previewCbs = null;
    recPcmCb = null;
    previewStopSpy = vi.fn();
    previewPushSpy = vi.fn();
    __setPreviewFactoryForTests((_chatId, callbacks) => {
      previewCbs = callbacks;
      return {
        push: (pcm) => previewPushSpy(pcm),
        finish: async () => '',
        stop: () => previewStopSpy(),
      };
    });
    useUiStore.getState().clearToasts();
    useVoiceStore.setState({ note: null, call: null, session: null, permission: null });
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'Manager',
        folder: 'm',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 1,
      },
      {
        chatId: 'c2',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'kitchen',
        folder: 'h',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 2,
      },
    ]);
    __setAudioOpenerForTests(stubOpener);
    __setRecorderFactoryForTests(async () => stubRecording());
    // Default: the upload resolves with a canned transcript.
    voiceNoteSpy = vi
      .spyOn(api, 'voiceNote')
      .mockResolvedValue({ ok: true, transcript: 'check the oven', text: 'check the oven' });
  });
  afterEach(() => {
    __setAudioOpenerForTests(null);
    __setRecorderFactoryForTests(null);
    __setPreviewFactoryForTests(null);
    voiceNoteSpy.mockRestore();
  });

  // ========================= VOICE NOTES (D1) =============================

  it('PTT voice note: start records the gesture; the recorder starts', async () => {
    await startVoiceNote('c1', 'ptt');
    const note = useVoiceStore.getState().note;
    expect(note?.chatId).toBe('c1');
    expect(note?.gesture).toBe('ptt');
    // A live recording is in flight (level callback wired for the waveform).
    expect(lastLevelCb).toBeTypeOf('function');
  });

  // Todoist 6hjvWFWppq7GJWWc — "patch not displaying transcript while i'm
  // speaking in dictation mode". The note overlay reads `note.transcript`, and
  // nothing ever wrote to it: the words only appeared after the upload returned.
  describe('live transcript while a note is being spoken', () => {
    it('paints each interim transcript into the overlay as the host sends it', async () => {
      await startVoiceNote('c1', 'toggle');
      expect(previewCbs).not.toBeNull();
      previewCbs!.onPartial('check on');
      expect(useVoiceStore.getState().note?.transcript).toBe('check on');
      previewCbs!.onPartial('check on agent two');
      expect(useVoiceStore.getState().note?.transcript).toBe('check on agent two');
    });

    it('feeds the recorder PCM into the live leg', async () => {
      await startVoiceNote('c1', 'toggle');
      const pcm = new Int16Array([1, 2, 3]);
      recPcmCb!(pcm);
      expect(previewPushSpy).toHaveBeenCalledWith(pcm);
    });

    it('closes the live leg when the note is sent, and a late partial paints nothing', async () => {
      await startVoiceNote('c1', 'toggle');
      const cbs = previewCbs!;
      await sendVoiceNote();
      expect(previewStopSpy).toHaveBeenCalledOnce();
      cbs.onPartial('too late');
      expect(useVoiceStore.getState().note).toBeNull();
    });

    it('closes the live leg on cancel, and a late partial does not leak into the next note', async () => {
      await startVoiceNote('c1', 'toggle');
      const stale = previewCbs!;
      cancelVoiceNote();
      expect(previewStopSpy).toHaveBeenCalledOnce();
      await startVoiceNote('c1', 'toggle');
      stale.onPartial('from the cancelled note');
      expect(useVoiceStore.getState().note?.transcript).toBe('');
    });

    it('a live-leg failure is surfaced loudly and does not stop the recording', async () => {
      await startVoiceNote('c1', 'toggle');
      previewCbs!.onPreviewError('socket closed');
      expect(
        useUiStore
          .getState()
          .errors.some((t) => /live transcript off.*socket closed/i.test(toastText(t))),
      ).toBe(true);
      await sendVoiceNote();
      expect(voiceNoteSpy).toHaveBeenCalled();
    });

    it('a live leg that throws on open is surfaced, and the note still records and sends', async () => {
      __setPreviewFactoryForTests(() => {
        throw new Error('no token');
      });
      await startVoiceNote('c1', 'toggle');
      expect(useUiStore.getState().errors.some((t) => /no token/.test(toastText(t)))).toBe(true);
      await sendVoiceNote();
      expect(voiceNoteSpy).toHaveBeenCalled();
    });
  });

  it('REAL PATH (D1 fidelity): the user message renders from the UPLOAD RESPONSE — no onTranscriptFinal is ever delivered', async () => {
    // This is the exact prod scenario the previous "fix" missed: the host
    // never streams an `audio.transcript_final` back over the audio WSS. The
    // ONLY source of the user's transcript is the POST /api/voice/note response.
    voiceNoteSpy.mockResolvedValue({ ok: true, transcript: 'buy oat milk', text: 'buy oat milk' });
    await startVoiceNote('c1', 'ptt');
    // Note: NOTHING feeds a transcript into the store here — no session, no
    // onTranscriptFinal. Under the old live-session code the echo read
    // `note.transcript` (still empty) and the message never appeared.
    await sendVoiceNote();
    expect(recStopSpy).toHaveBeenCalledOnce();
    expect(voiceNoteSpy).toHaveBeenCalledWith('c1', expect.any(Blob), '');
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    const echoed = tl.find((e) => e.role === 'user' && e.content === 'buy oat milk');
    expect(echoed).toBeDefined();
    // localId lets the persisted [voice • web] copy reconcile on replay; the turn
    // is delivered (upload 200) so it renders as sent, not a perpetual "Sending…".
    expect(echoed?.localId).toBeTruthy();
    expect(echoed?.deliveryPending).toBeFalsy();
    expect(useVoiceStore.getState().note).toBeNull();
  });

  it('a second commit while the note is uploading does not send it twice', async () => {
    let resolveUpload!: (v: { ok: true; transcript: string; text: string }) => void;
    voiceNoteSpy.mockReturnValue(
      new Promise((res) => {
        resolveUpload = res;
      }),
    );
    await startVoiceNote('c1', 'toggle');
    const first = sendVoiceNote();
    await sendVoiceNote();
    resolveUpload({ ok: true, transcript: 'hi', text: 'hi' });
    await first;
    expect(voiceNoteSpy).toHaveBeenCalledOnce();
    expect(recStopSpy).toHaveBeenCalledOnce();
  });

  it('APPEARS LIVE: the voice message shows a transcribing bubble the instant sending begins, then fills in when the upload returns', async () => {
    // The point of "appear live" (the user, patch/todo.md): the bubble must show the
    // moment the user finishes speaking — NOT only after the (slow, on train
    // wifi) upload + Whisper round-trip. We hold the upload open to prove the
    // bubble is already in the timeline while it is still in flight.
    let resolveUpload!: (v: { ok: true; transcript: string; text: string }) => void;
    voiceNoteSpy.mockReturnValue(
      new Promise((res) => {
        resolveUpload = res;
      }),
    );
    // Clean timeline so we assert purely on this note's bubble (beforeEach
    // hydrates rows but does not clear timelines).
    useChatStore.setState({ timelines: { c1: [] } });
    await startVoiceNote('c1', 'ptt');
    const p = sendVoiceNote();
    // The optimistic insert happens synchronously before the upload await.
    await Promise.resolve();
    const mid = useChatStore.getState().timelines['c1'] ?? [];
    const pending = mid.find((e) => e.role === 'user' && e.transcribing === true);
    expect(pending).toBeDefined();
    expect(pending?.localId).toBeTruthy();
    expect(pending?.content ?? '').toBe(''); // no transcript yet — it's live/transcribing
    // Upload returns → the SAME bubble fills in, transcribing cleared.
    resolveUpload({ ok: true, transcript: 'check the oven', text: 'check the oven' });
    await p;
    const done = useChatStore.getState().timelines['c1'] ?? [];
    const users = done.filter((e) => e.role === 'user');
    expect(users.length).toBe(1); // no duplicate bubble
    expect(users[0]?.localId).toBe(pending?.localId);
    expect(users[0]?.content).toBe('check the oven');
    expect(users[0]?.transcribing).toBeFalsy();
    expect(useVoiceStore.getState().note).toBeNull();
  });

  it('APPEARS LIVE: a failed upload removes the transcribing bubble (NO orphaned live placeholder)', async () => {
    useUiStore.getState().clearToasts();
    // Start from a clean timeline so we assert purely on this note's bubble.
    useChatStore.setState({ timelines: { c1: [] } });
    voiceNoteSpy.mockRejectedValue(new Error('groq 500'));
    await startVoiceNote('c1', 'ptt');
    await sendVoiceNote();
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    expect(tl.some((e) => e.transcribing === true)).toBe(false);
    expect(tl.some((e) => e.role === 'user')).toBe(false);
    expect(useUiStore.getState().errors[0]?.message).toBe('Voice note failed');
  });

  it('sendVoiceNote does NOT echo an empty/whitespace-only returned transcript', async () => {
    voiceNoteSpy.mockResolvedValue({ ok: true, transcript: '   ', text: '' });
    await startVoiceNote('c1', 'toggle');
    const before = (useChatStore.getState().timelines['c1'] ?? []).length;
    await sendVoiceNote();
    const after = (useChatStore.getState().timelines['c1'] ?? []).length;
    expect(after).toBe(before);
    expect(useVoiceStore.getState().note).toBeNull();
  });

  it('a failed upload surfaces a toast and clears the note (NO silent drop)', async () => {
    useUiStore.getState().clearToasts();
    voiceNoteSpy.mockRejectedValue(new Error('groq 500'));
    await startVoiceNote('c1', 'ptt');
    await sendVoiceNote();
    expect(useVoiceStore.getState().note).toBeNull();
    expect(useUiStore.getState().errors[0]?.message).toBe('Voice note failed');
  });

  it('a failed recorder start surfaces a toast and clears the note', async () => {
    useUiStore.getState().clearToasts();
    __setRecorderFactoryForTests(async () => {
      throw new Error('mic denied');
    });
    await startVoiceNote('c1', 'ptt');
    expect(useVoiceStore.getState().note).toBeNull();
    expect(useUiStore.getState().errors[0]?.message).toBe('Voice note failed');
  });

  it('sendVoiceNote with nothing recorded (released before the mic started) surfaces a toast', async () => {
    useUiStore.getState().clearToasts();
    // A recorder factory that never resolves → no activeRecording when we send.
    __setRecorderFactoryForTests(() => new Promise<VoiceRecording>(() => {}));
    void startVoiceNote('c1', 'ptt');
    await sendVoiceNote();
    expect(useVoiceStore.getState().note).toBeNull();
    expect(useUiStore.getState().errors[0]?.message).toBe('Nothing recorded');
    expect(voiceNoteSpy).not.toHaveBeenCalled();
  });

  it('tap-toggle: promote retags the note to a toggle session; ⏎ then uploads', async () => {
    await startVoiceNote('c2', 'ptt');
    expect(useVoiceStore.getState().note?.gesture).toBe('ptt');
    promoteNoteToToggle();
    expect(useVoiceStore.getState().note?.gesture).toBe('toggle');
    expect(useVoiceStore.getState().note?.chatId).toBe('c2');
    await sendVoiceNote();
    expect(useVoiceStore.getState().note).toBeNull();
    expect(recStopSpy).toHaveBeenCalledOnce();
    const tl = useChatStore.getState().timelines['c2'] ?? [];
    expect(tl.some((e) => e.role === 'user' && e.content === 'check the oven')).toBe(true);
  });

  // --- hotkey/mic release: tap vs genuine press-and-hold (spec/07 § mode 1) ---
  //
  // THE ⌘; BUG: the hotkey committed on every keyup regardless of how briefly
  // the chord was held, so a ~100ms keypress uploaded a ~100ms clip and the note
  // died instantly with "transcription failed". A press that short is a tap, and
  // a tap opens a sustained session instead.

  it('release under the tap threshold opens a sustained session instead of committing', async () => {
    useUiStore.setState({ errors: [] });
    await startVoiceNote('c2', 'ptt');
    releaseVoiceNoteHold(TAP_THRESHOLD_MS - 1);
    // Still listening, now on the toggle gesture (⏎ sends, esc cancels).
    expect(useVoiceStore.getState().note?.gesture).toBe('toggle');
    expect(useVoiceStore.getState().note?.chatId).toBe('c2');
    // Nothing was uploaded: no clip, no failed transcription, no error toast.
    expect(recStopSpy).not.toHaveBeenCalled();
    expect(voiceNoteSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('release after a genuine press-and-hold commits the utterance', async () => {
    await startVoiceNote('c2', 'ptt');
    releaseVoiceNoteHold(TAP_THRESHOLD_MS);
    await vi.waitFor(() => expect(useVoiceStore.getState().note).toBeNull());
    expect(recStopSpy).toHaveBeenCalledOnce();
    const tl = useChatStore.getState().timelines['c2'] ?? [];
    expect(tl.some((e) => e.role === 'user' && e.content === 'check the oven')).toBe(true);
  });

  it('release does not commit a note already promoted to a toggle session', async () => {
    await startVoiceNote('c1', 'ptt');
    promoteNoteToToggle();
    // A late/duplicate keyup (macOS drops keyups while ⌘ is held) must not
    // commit the session the user is still dictating into.
    releaseVoiceNoteHold(5_000);
    expect(useVoiceStore.getState().note?.gesture).toBe('toggle');
    expect(voiceNoteSpy).not.toHaveBeenCalled();
  });

  it('release is a no-op when there is no in-flight note', () => {
    expect(() => releaseVoiceNoteHold(10)).not.toThrow();
    expect(useVoiceStore.getState().note).toBeNull();
    expect(voiceNoteSpy).not.toHaveBeenCalled();
  });

  it('Esc cancels a voice note WITHOUT uploading (recorder cancelled, no echo)', async () => {
    await startVoiceNote('c1', 'toggle');
    cancelVoiceNote();
    expect(useVoiceStore.getState().note).toBeNull();
    expect(recCancelSpy).toHaveBeenCalledOnce();
    expect(recStopSpy).not.toHaveBeenCalled();
    expect(voiceNoteSpy).not.toHaveBeenCalled();
  });

  it('live level updates the overlay waveform as the user speaks', async () => {
    await startVoiceNote('c1', 'ptt');
    lastLevelCb?.(0.42);
    expect(useVoiceStore.getState().note?.level).toBe(0.42);
  });

  it('if the note is cancelled while the recorder is still starting, the late recording is cancelled', async () => {
    let resolveStart: ((r: VoiceRecording) => void) | undefined;
    __setRecorderFactoryForTests(
      () =>
        new Promise<VoiceRecording>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const p = startVoiceNote('c1', 'ptt');
    cancelVoiceNote();
    expect(useVoiceStore.getState().note).toBeNull();
    const late = stubRecording();
    resolveStart!(late);
    await p;
    // The late recorder is cancelled rather than left running.
    expect(recCancelSpy).toHaveBeenCalled();
  });

  it('sendVoiceNote is a no-op when there is no in-flight note', async () => {
    await sendVoiceNote();
    expect(recStopSpy).not.toHaveBeenCalled();
    expect(voiceNoteSpy).not.toHaveBeenCalled();
  });

  it('promoteNoteToToggle is a no-op when there is no in-flight note', () => {
    expect(() => promoteNoteToToggle()).not.toThrow();
    expect(useVoiceStore.getState().note).toBeNull();
  });

  it('does not start a second voice interaction while one is in flight', async () => {
    await startVoiceNote('c1', 'ptt');
    await startVoiceNote('c2', 'ptt');
    expect(useVoiceStore.getState().note?.chatId).toBe('c1');
  });

  it('does not start a voice note while already on a call', async () => {
    await startVoiceCall('c1');
    await startVoiceNote('c2', 'ptt');
    expect(useVoiceStore.getState().note).toBeNull();
  });

  // ========================= VOICE CALLS ==================================

  it('voice call: mute toggles the session mute; end tears it down', async () => {
    await startVoiceCall('c1');
    expect(useVoiceStore.getState().call?.chatId).toBe('c1');
    toggleCallMute();
    expect(useVoiceStore.getState().call?.muted).toBe(true);
    expect(muteSpy).toHaveBeenLastCalledWith(true);
    endVoiceCall();
    expect(useVoiceStore.getState().call).toBeNull();
    expect(endSpy).toHaveBeenCalledWith('ended');
  });

  it('a call sounds when it connects and again when it ends, from either end', async () => {
    const sound = vi.mocked(playCallSound);
    sound.mockClear();
    await startVoiceCall('c1');
    // Connected is the host acknowledging the session, not the socket opening.
    expect(sound.mock.calls).toEqual([]);
    lastCallbacks?.onState?.('listening', 'sess-1');
    expect(sound.mock.calls).toEqual([['connected']]);
    endVoiceCall();
    expect(sound.mock.calls).toEqual([['connected'], ['ended']]);
    // The call moving to another device sounds too, and a call that is not live makes no sound.
    await startVoiceCall('c1');
    lastCallbacks?.onState?.('listening', 'sess-1');
    lastCallbacks?.onClose('transferred');
    expect(sound.mock.calls.map((c) => c[0])).toEqual(['connected', 'ended', 'connected', 'ended']);
    endVoiceCall();
    expect(sound).toHaveBeenCalledTimes(4);
  });

  it('the passed to agent sound plays when the voice agent passes a request on', async () => {
    const sound = vi.mocked(playCallSound);
    await startVoiceCall('c1');
    sound.mockClear();
    lastCallbacks?.onPassedToAgent?.();
    expect(sound.mock.calls).toEqual([['passed-to-agent']]);
    endVoiceCall();
  });

  it('the switch-over sound plays when a provider session limit carries the call on', async () => {
    const sound = vi.mocked(playCallSound);
    await startVoiceCall('c1');
    sound.mockClear();
    lastCallbacks?.onCallSwitched?.();
    expect(sound.mock.calls).toEqual([['switched']]);
    endVoiceCall();
  });

  it('the call bar follows the voice agent to another chat', async () => {
    await startVoiceCall('c1');
    lastCallbacks?.onChatSwitched?.('c2');
    expect(useVoiceStore.getState().call?.chatId).toBe('c2');
    endVoiceCall();
  });

  it('a call the agent ends is a clean hang-up: sound, cleared, no redial', async () => {
    const sound = vi.mocked(playCallSound);
    await startVoiceCall('c1');
    sound.mockClear();
    lastCallbacks?.onClose('ended_by_agent');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(sound.mock.calls).toEqual([['ended']]);
  });

  it('a call that drops redials by itself, naming the session it was on so the host resumes it', async () => {
    vi.useFakeTimers();
    try {
      const opened: Array<{ resumes?: string }> = [];
      __setAudioOpenerForTests(async (o) => {
        opened.push({ ...(o.resumes !== undefined ? { resumes: o.resumes } : {}) });
        return stubOpener(o);
      });
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      lastCallbacks?.onClose();
      expect(useVoiceStore.getState().call).not.toBeNull();
      expect(useVoiceStore.getState().call?.phase).toBe('connecting');
      await vi.advanceTimersByTimeAsync(CALL_RESUME_DELAYS_MS[0] ?? 0);
      expect(opened).toEqual([{}, { resumes: 'sess-1' }]);
      expect(useVoiceStore.getState().call).not.toBeNull();
    } finally {
      vi.useRealTimers();
      endVoiceCall();
    }
  });

  it('the agent-working cue plays while the agent works and stops the moment it speaks', async () => {
    await startVoiceCall('c1');
    lastCallbacks?.onState?.('listening', 'sess-1');
    useVoiceStore.setState((s) => ({
      call: s.call && {
        ...s.call,
        direct: {
          setup: 'x',
          status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
        },
      },
    }));
    const status = (line: 'working' | 'speaking', workingSince: number | null) =>
      useVoiceStore.getState().setDirectStatus({ line, workingSince, failure: null, pending: 0 });
    status('working', 1000);
    expect(looping('agent-working')).toBe(true);
    // The voice starts reading the reply while the chat's work is still on.
    status('speaking', 1000);
    expect(looping('agent-working')).toBe(false);
    status('working', 1000);
    expect(looping('agent-working')).toBe(true);
    status('working', null);
    expect(looping('agent-working')).toBe(false);
    endVoiceCall();
  });

  it('a dropped call plays reconnecting while it redials, then reconnected', async () => {
    vi.useFakeTimers();
    try {
      const sound = vi.mocked(playCallSound);
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      sound.mockClear();
      vi.mocked(syncCallSoundLoop).mockClear();
      lastCallbacks?.onClose();
      expect(useVoiceStore.getState().call?.reconnecting).toBe(true);
      expect(looping('reconnecting')).toBe(true);
      // A redial is not a first dial: the connecting pulse stays off.
      expect(looping('connecting')).toBe(false);
      await vi.advanceTimersByTimeAsync(CALL_RESUME_DELAYS_MS[0] ?? 0);
      expect(useVoiceStore.getState().call?.reconnecting).toBe(true);
      lastCallbacks?.onState?.('listening', 'sess-1');
      expect(useVoiceStore.getState().call?.reconnecting).toBe(false);
      expect(looping('reconnecting')).toBe(false);
      expect(sound.mock.calls).toEqual([['reconnected']]);
    } finally {
      vi.useRealTimers();
      endVoiceCall();
    }
  });

  it('the connecting pulse plays from the tap until the provider is ready, then connected', async () => {
    vi.mocked(syncCallSoundLoop).mockClear();
    const sound = vi.mocked(playCallSound);
    const opening = startVoiceCall('c1');
    expect(looping('connecting')).toBe(true);
    await opening;
    // The session is open, but the host holds it in `connecting` while the
    // provider sets up: still connecting, nothing else played.
    sound.mockClear();
    lastCallbacks?.onState?.('connecting', 'sess-1');
    expect(looping('connecting')).toBe(true);
    expect(sound).not.toHaveBeenCalled();
    lastCallbacks?.onState?.('listening', 'sess-1');
    expect(looping('connecting')).toBe(false);
    expect(sound.mock.calls).toEqual([['connected']]);
    endVoiceCall();
  });

  it('an incoming agent call rings until it is answered or dismissed', () => {
    useVoiceStore
      .getState()
      .setIncoming({ callId: 'k1', chatId: 'c1', message: undefined, receivedAt: 0 });
    expect(looping('agent-calling')).toBe(true);
    useVoiceStore.getState().setIncoming(null);
    expect(looping('agent-calling')).toBe(false);
  });

  it('the host going away mid-call redials rather than hanging up', async () => {
    vi.useFakeTimers();
    try {
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      lastCallbacks?.onError('host_unreachable: h1 went offline mid-session');
      lastCallbacks?.onClose();
      expect(useVoiceStore.getState().call?.phase).toBe('connecting');
    } finally {
      vi.useRealTimers();
      endVoiceCall();
    }
  });

  it('a call whose resume window runs out ends with the ended sound, and never opens a fresh session', async () => {
    vi.useFakeTimers();
    try {
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      const opened: Array<{ resumes?: string }> = [];
      __setAudioOpenerForTests(async (o) => {
        opened.push({ ...(o.resumes !== undefined ? { resumes: o.resumes } : {}) });
        throw new Error('host unreachable');
      });
      lastCallbacks?.onClose();
      await vi.advanceTimersByTimeAsync(CALL_RESUME_WINDOW_MS + 1_000);
      expect(useVoiceStore.getState().call).toBeNull();
      expect(playCallSound).toHaveBeenCalledWith('ended');
      const tries = opened.length;
      expect(tries).toBeGreaterThan(1);
      await vi.advanceTimersByTimeAsync(10 * CALL_RESUME_WINDOW_MS);
      expect(opened).toHaveLength(tries);
      expect(opened.every((o) => o.resumes === 'sess-1')).toBe(true);
    } finally {
      vi.useRealTimers();
      endVoiceCall();
    }
  });

  it("the call log goes to the host before the call ends (the heartbeat echo is the session's own)", async () => {
    sendSpy.mockClear();
    await startVoiceCall('c1');
    lastCallbacks?.onState?.('listening', 'sess-1');
    lastCallbacks?.onHeartbeat?.({ type: 'audio.heartbeat', sessionId: 'sess-1', n: 0 });
    expect(sendSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'audio.heartbeat' }));
    lastCallbacks?.onState?.('transcribing', 'sess-1');
    lastCallbacks?.onTranscriptFinal('hello', true);
    lastCallbacks?.onReplyAudio?.(0);
    lastCallbacks?.onTtsEnd(false);
    endSpy.mockClear();
    endVoiceCall();
    const log = sendSpy.mock.calls
      .map((c) => c[0] as { type: string; entries?: Array<{ kind: string }> })
      .find((f) => f.type === 'audio.call_log');
    expect(log?.entries?.map((e) => e.kind)).toEqual(['turn', 'quality']);
    expect(endSpy).toHaveBeenCalledWith('ended');
  });

  it('a heartbeat that stops shows lost contact; the session is not hung up or redialled', async () => {
    vi.useFakeTimers();
    try {
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      lastCallbacks?.onHeartbeat?.({ type: 'audio.heartbeat', sessionId: 'sess-1', n: 0 });
      endSpy.mockClear();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(useVoiceStore.getState().call?.reconnecting).toBe(true);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(endSpy).not.toHaveBeenCalled();
      expect(useVoiceStore.getState().call).not.toBeNull();
      lastCallbacks?.onHeartbeat?.({ type: 'audio.heartbeat', sessionId: 'sess-1', n: 1 });
      expect(useVoiceStore.getState().call?.reconnecting).toBe(false);
    } finally {
      vi.useRealTimers();
      endVoiceCall();
    }
  });

  it('End while the line is reconnecting reaches the host through the server', async () => {
    const wsSend = vi.fn();
    setActiveWs({ send: wsSend } as never);
    try {
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      lastCallbacks?.onClose?.('closed');
      expect(useVoiceStore.getState().call?.reconnecting).toBe(true);
      endVoiceCall();
      expect(wsSend).toHaveBeenCalledWith({
        type: 'voice.end_call_request',
        chatId: 'c1',
        sessionId: 'sess-1',
        requestId: 'end-sess-1',
      });
      expect(useVoiceStore.getState().call).toBeNull();
    } finally {
      callEnds.reset();
      setActiveWs(null);
    }
  });

  it('a call that fails before the host answers ends its session on the host, not held for 2 minutes', async () => {
    const wsSend = vi.fn();
    setActiveWs({ send: wsSend } as never);
    try {
      await startVoiceCall('c1');
      // Never acknowledged: the host errors before its first turn state.
      lastCallbacks?.onError('backend unavailable');
      expect(useVoiceStore.getState().call).toBeNull();
      expect(wsSend).toHaveBeenCalledWith({
        type: 'voice.end_call_request',
        chatId: 'c1',
        sessionId: 'sess-1',
        requestId: 'end-sess-1',
      });
    } finally {
      callEnds.reset();
      setActiveWs(null);
    }
  });

  it('End while still connecting ends the session the dial opened', async () => {
    const wsSend = vi.fn();
    setActiveWs({ send: wsSend } as never);
    try {
      await startVoiceCall('c1');
      endVoiceCall();
      expect(wsSend).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'voice.end_call_request', sessionId: 'sess-1' }),
      );
    } finally {
      callEnds.reset();
      setActiveWs(null);
    }
  });

  it('closing the page while the call is connecting ends it too', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await startVoiceCall('c1');
      window.dispatchEvent(new Event('pagehide'));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(
        JSON.parse((fetchSpy.mock.calls[0] as [string, RequestInit])[1].body as string),
      ).toMatchObject({
        sessionId: 'sess-1',
      });
    } finally {
      endVoiceCall();
      callEnds.reset();
      vi.unstubAllGlobals();
    }
  });

  it('closing the page ends the call at once through a keepalive request, not the 120 s hold', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      window.dispatchEvent(new Event('pagehide'));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/voice/end');
      expect(init.method).toBe('POST');
      expect(init.keepalive).toBe(true);
      expect(JSON.parse(init.body as string)).toEqual({
        type: 'voice.end_call_request',
        chatId: 'c1',
        sessionId: 'sess-1',
        requestId: 'end-sess-1',
      });
      endVoiceCall();
      // Once the call is over, a page close is nobody's business.
      window.dispatchEvent(new Event('pagehide'));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the browser's audio devices changing mid-call goes into the call log", async () => {
    const devices = new EventTarget();
    Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true });
    try {
      sendSpy.mockClear();
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      lastCallbacks?.onHeartbeat?.({ type: 'audio.heartbeat', sessionId: 'sess-1', n: 0 });
      devices.dispatchEvent(new Event('devicechange'));
      endVoiceCall();
      // Once the call is over, a change is nobody's business.
      devices.dispatchEvent(new Event('devicechange'));
      const log = sendSpy.mock.calls
        .map((c) => c[0] as { type: string; entries?: Array<{ kind: string; reason?: string }> })
        .find((f) => f.type === 'audio.call_log');
      expect(log?.entries?.[0]).toMatchObject({
        kind: 'audio_stopped',
        reason: 'output_device_changed',
      });
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('a call that drops while the page is hidden does not dial when it is seen again', async () => {
    vi.useFakeTimers();
    try {
      const opened: number[] = [];
      __setAudioOpenerForTests(async (o) => {
        opened.push(Date.now());
        return stubOpener(o);
      });
      await startVoiceCall('c1');
      lastCallbacks?.onState?.('listening', 'sess-1');
      lastCallbacks?.onClose();
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(opened).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      endVoiceCall();
    }
  });

  it('barge-in: while the agent speaks, a user utterance flips the call back to listening', async () => {
    await startVoiceCall('c1');
    lastCallbacks?.onTtsStart();
    expect(useVoiceStore.getState().call?.agentSpeaking).toBe(true);
    lastCallbacks?.onBargeIn();
    expect(useVoiceStore.getState().call?.agentSpeaking).toBe(false);
    expect(useVoiceStore.getState().call?.speaker).toBe('YOU');
  });

  it('startVoiceCall surfaces a failed open() as a toast and clears the call', async () => {
    useUiStore.getState().clearToasts();
    __setAudioOpenerForTests(async () => {
      throw new Error('mic denied');
    });
    await startVoiceCall('c1');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(useUiStore.getState().errors[0]).toMatchObject({
      message: 'Call failed',
      detail: 'mic denied',
    });
  });

  it('D3: a tts_unavailable audio error opens read-aloud setup and ends the call', async () => {
    useUiStore.getState().clearToasts();
    await startVoiceCall('c1');
    lastCallbacks?.onError('tts_unavailable: ECONNREFUSED 127.0.0.1:5019');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(endSpy).toHaveBeenCalledWith('ended');
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useFeatureSetupStore.getState().request).toMatchObject({ feature: 'readAloud' });
    useFeatureSetupStore.getState().close();
  });

  it('a non-TTS onError from the call session pushes the generic toast and ends the call', async () => {
    useUiStore.getState().clearToasts();
    await startVoiceCall('c1');
    vi.mocked(playCallSound).mockClear();
    lastCallbacks?.onError('backend unavailable');
    expect(vi.mocked(playCallSound).mock.calls).toEqual([['failed']]);
    expect(useVoiceStore.getState().call).toBeNull();
    expect(endSpy).toHaveBeenCalledWith('ended');
    expect(useUiStore.getState().errors[0]).toMatchObject({
      message: 'Call failed',
      detail: 'backend unavailable',
    });
  });

  it('if the call is ended while the session is still opening, the late session is ended immediately', async () => {
    let resolveOpen: ((s: AudioSession) => void) | undefined;
    __setAudioOpenerForTests(
      (opts) =>
        new Promise((resolve) => {
          lastCallbacks = opts.callbacks;
          resolveOpen = resolve;
        }),
    );
    const p = startVoiceCall('c1');
    endVoiceCall();
    expect(useVoiceStore.getState().call).toBeNull();
    resolveOpen!({
      sessionId: 'late-call',
      chatId: 'c1',
      setMuted: () => {},
      setSessionMode: () => {},
      speak: () => {},
      sendPcm: () => {},
      finishDictation: () => {},
      isMuted: () => false,
      send: () => true,
      end: (reason?: string) => endSpy(reason),
    });
    await p;
    expect(endSpy).toHaveBeenCalledWith('cancelled');
  });

  it('toggleCallMute and endVoiceCall are no-ops when there is no active call', () => {
    expect(() => toggleCallMute()).not.toThrow();
    expect(() => endVoiceCall()).not.toThrow();
    expect(endSpy).not.toHaveBeenCalled();
  });

  it('a call stays on the chat it was started on: starting one from another chat does not move it', async () => {
    await startVoiceCall('c1');
    await startVoiceCall('c2');
    expect(useVoiceStore.getState().call?.chatId).toBe('c1');
    expect(endSpy).not.toHaveBeenCalled();
  });

  it('starting a call ends any in-flight voice note first', async () => {
    await startVoiceNote('c1', 'ptt');
    expect(useVoiceStore.getState().note).not.toBeNull();
    await startVoiceCall('c1');
    expect(useVoiceStore.getState().note).toBeNull();
    expect(useVoiceStore.getState().call).not.toBeNull();
  });

  it('onTranscriptPartial updates the live call transcript and last line', async () => {
    await startVoiceCall('c1');
    lastCallbacks?.onTranscriptPartial('check on');
    expect(useVoiceStore.getState().call?.transcript).toBe('check on');
    expect(useVoiceStore.getState().call?.lastLine).toBe('check on');
    expect(useVoiceStore.getState().call?.speaker).toBe('YOU');
  });

  it('onTranscriptFinal writes nothing into the chat: the host’s own message is the transcript', async () => {
    await startVoiceCall('c1');
    const before = (useChatStore.getState().timelines['c1'] ?? []).length;
    lastCallbacks?.onTranscriptFinal('  hello there  ', true);
    expect(useVoiceStore.getState().call?.transcript).toBe('');
    expect(useVoiceStore.getState().call?.lastLine).toBe('  hello there  ');
    expect((useChatStore.getState().timelines['c1'] ?? []).length).toBe(before);
  });

  it('onTtsStart labels the speaker from the target chat name', async () => {
    await startVoiceCall('c2');
    lastCallbacks?.onTtsStart();
    expect(useVoiceStore.getState().call?.speaker).toBe('KITCHEN');
    lastCallbacks?.onTtsEnd(false);
    expect(useVoiceStore.getState().call?.agentSpeaking).toBe(false);
  });

  it('onTtsStart falls back to "AGENT" when the target chat is unknown', async () => {
    await startVoiceCall('unknown-chat');
    lastCallbacks?.onTtsStart();
    expect(useVoiceStore.getState().call?.speaker).toBe('AGENT');
  });

  it('onLevel updates the call level meter', async () => {
    await startVoiceCall('c1');
    lastCallbacks?.onLevel(0.77);
    expect(useVoiceStore.getState().call?.level).toBe(0.77);
  });

  it('the call session onClose stub runs without error', async () => {
    await startVoiceCall('c1');
    expect(() => lastCallbacks?.onClose()).not.toThrow();
  });

  it('onTranscriptFinal/onTtsStart after the call has ended (race) do not throw', async () => {
    await startVoiceCall('c1');
    const cb = lastCallbacks!;
    endVoiceCall();
    expect(useVoiceStore.getState().call).toBeNull();
    expect(() => {
      cb.onTranscriptFinal('late text', true);
      cb.onTtsStart();
    }).not.toThrow();
  });
});

// spec/07 § Two kinds of call: every call button goes through startCall, which
// reads the account's one call mode; nothing chooses per call.
describe('startCall follows the account call mode', () => {
  beforeEach(() => {
    vi.mocked(startDirectCall).mockClear();
    useVoiceStore.setState({ note: null, call: null, session: null, permission: null });
    __setAudioOpenerForTests(stubOpener);
  });
  afterEach(() => {
    __setAudioOpenerForTests(null);
    endVoiceCall({ silent: true });
    usePreferencesStore.setState({ loaded: false });
  });

  it('proxy starts a voice agent call and never a direct one', async () => {
    usePreferencesStore.setState((s) => ({
      loaded: true,
      preferences: { ...s.preferences, callMode: 'proxy' },
    }));
    await startCall('c1');
    expect(useVoiceStore.getState().call?.chatId).toBe('c1');
    expect(useVoiceStore.getState().call?.direct).toBeNull();
    expect(startDirectCall).not.toHaveBeenCalled();
  });

  it('direct starts a direct call and no voice agent call', async () => {
    usePreferencesStore.setState((s) => ({
      loaded: true,
      preferences: { ...s.preferences, callMode: 'direct' },
    }));
    await startCall('c1');
    expect(startDirectCall).toHaveBeenCalledWith('c1');
    expect(useVoiceStore.getState().call).toBeNull();
  });

  it('refuses loudly before the settings have loaded', async () => {
    usePreferencesStore.setState({ loaded: false });
    await startCall('c1');
    expect(startDirectCall).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().call).toBeNull();
    expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
  });
});
