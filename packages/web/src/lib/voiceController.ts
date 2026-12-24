// voiceController — bridges the voice gestures (mode 1/2/3) to the audio plane
// (lib/audioSession.ts) and the voiceStore. Components call these functions;
// the controller owns the AudioSession lifecycle and routes audio-plane
// callbacks into the store so the overlays render live state.
//
// spec/07 ## Voice-input modes / ## Barge-in / ## Permission prompts during
// voice / ## Focus-follow.

import { callSurface, mySurfaceId, quiet } from './callSurface.js';
import { setLaunch } from './callDriver.js';
import { stopCallVideo } from './callVideo.js';
import { playCallSound, syncCallSoundLoop } from './callSound.js';
import { modeRequiresAddress, videoSupport, type AudioSessionMode } from '@patch/wire/audio';
import type { PauseReason } from '@patch/wire/call-model';
import { remoteCallOnChat } from '../stores/voiceStore.js';
import type { AudioSessionDeps } from './audioSession.js';
import { startDictationPreview, type DictationPreview } from './dictationPreview.js';
import { startRecording, type VoiceRecording, type VoiceRecorderDeps } from './voiceRecorder.js';
import { useVoiceStore, type VoiceNoteGesture } from '../stores/voiceStore.js';
import { bytesToSamples, useChatStore, requirePreferences } from '@patch/client';
import { recordings } from './recordings.js';
import { takeUpNow, watchNote } from './resumeRecordings.js';
import { ensureVoiceReady } from './voiceReadiness.js';
import { useUiStore } from '../stores/uiStore.js';
import { watchCallDevices } from './callAudio.js';
import { watchCallHeadphones } from './callHeadphones.js';
import { logCall } from './callLog.js';
import { setDirectCallMuted, startDirectCall } from './direct/directCall.js';
import { errorCopy } from '@patch/wire';

// The looping call sounds follow the call's state (spec/07 § Call sounds):
// connecting until the call is ready, reconnecting while a dropped
// line redials, and the agent ringing while an incoming call waits.
useVoiceStore.subscribe((s) => {
  const call = s.call;
  // A paused call holds no session and is not being placed: it makes no sound,
  // and an agent's call rings over it (spec/07 § Pause).
  const live = call !== null && call.paused === null;
  // Connecting lasts until the call is ready: a voice agent call's first state
  // past `connecting` from the host, which holds it there until the provider has
  // set up (ElevenLabs takes seconds after the socket opens), or a direct call's
  // microphone opening (it has no session to the host at all).
  // The ring starts on the press: a call asked for and not yet told of by the host (its intent) is connecting.
  const placing = call === null && s.intent !== null;
  syncCallSoundLoop(
    'connecting',
    placing || (live && !call.reconnecting && call.phase === 'connecting'),
  );
  syncCallSoundLoop('reconnecting', live && call.reconnecting);
  syncCallSoundLoop('agent-calling', s.incomingCall !== null && !live);
  // The agent-working sound is the direct call's own (direct/directCall.ts), not read from here.
});

/** Test seam: inject the mic recorder factory used by the NOTE path (mode 1). */
type RecorderFactory = (deps?: VoiceRecorderDeps) => Promise<VoiceRecording>;
let recorderImpl: RecorderFactory = startRecording;
export function __setRecorderFactoryForTests(r: RecorderFactory | null): void {
  recorderImpl = r ?? startRecording;
}

/** Test seam: inject the live-transcript session opener for the NOTE path. */
let previewImpl: typeof startDictationPreview = startDictationPreview;
export function __setPreviewFactoryForTests(p: typeof startDictationPreview | null): void {
  previewImpl = p ?? startDictationPreview;
}

// The in-flight note recording (null until the mic has finished spinning up).
let activeRecording: VoiceRecording | null = null;
// The live-transcript leg tee'd off that recording (spec/07 § Live transcript).
let activePreview: DictationPreview | null = null;

/** Close the note's live-transcript leg, if one is open. Never commits a turn. */
function endNotePreview(): void {
  activePreview?.stop();
  activePreview = null;
}

// --------------------------------------------------------------------------
// Mode 1 — voice note (single turn)
// --------------------------------------------------------------------------

/**
 * Tee the note's recording into a host audio session so the overlay paints the
 * interim transcript while the user is still speaking (spec/07 § Live
 * transcript). Strictly additive: the clip and the transcript uploaded from it
 * are what the note actually sends. A failure here is reported, never swallowed,
 * and never aborts the recording it decorates.
 */
function startNotePreview(chatId: string, rec: VoiceRecording): void {
  // Optional beside the note's clip (spec/07 § Dictation into the composer): logged, not shown.
  const fail = (message: string): void => console.error(`[patch-voice] no live words: ${message}`);
  try {
    const preview = previewImpl(chatId, {
      onPartial: (text) => {
        // A stale leg (note ended or replaced) must not paint into the next note.
        if (activePreview === preview) useVoiceStore.getState().setNoteTranscript(text);
      },
      onPreviewError: fail,
    });
    activePreview = preview;
    rec.onPcm((pcm) => activePreview?.push(pcm));
  } catch (err) {
    activePreview = null;
    fail((err as Error).message);
  }
}

/**
 * Begin a voice-note overlay targeting `chatId`. `gesture` records whether the
 * user is press-and-holding (release sends) or toggled a Superwhisper-style
 * session (⏎ sends). Starts recording the mic LOCALLY (record-and-upload) — it
 * does NOT open the streaming audio WSS. `sendVoiceNote` uploads the clip and
 * echoes the transcript the HTTP response returns.
 *
 * WHY UPLOAD, NOT WSS-STREAM: the streaming path only rendered the user's own
 * words if the host streamed an `audio.transcript_final` back over the audio
 * WSS and the client echoed it. On prod the audio plane is flaky (Kokoro/STT
 * partials aren't emitted), so the final never arrived and the spoken message
 * NEVER appeared — even though a reply came back. The upload path takes the
 * transcript straight from the `POST /api/voice/note` response, exactly like
 * the reliable mobile path, so it has no such dependency. NO FALLBACK: a failed
 * record/upload is surfaced loudly, never a silent no-op.
 *
 * `prefix` is whatever was already typed into the composer this note was started
 * from: starting a note must never throw those words away, so they lead the
 * committed turn and the transcript is appended to them (spec/07 § 1. Voice
 * note). Notes started where there is no composer pass nothing.
 */
export async function startVoiceNote(
  chatId: string,
  gesture: VoiceNoteGesture,
  prefix: string = '',
  deps?: VoiceRecorderDeps,
): Promise<void> {
  const store = useVoiceStore.getState();
  if (store.note || store.call) return; // already in a voice interaction
  store.startNote(chatId, gesture, prefix);
  activeRecording = null;
  await (async () => {
    try {
      const rec = await recorderImpl(deps);
      // The overlay may have been cancelled while the mic was spinning up.
      if (useVoiceStore.getState().note === null) {
        rec.cancel();
        return;
      }
      useVoiceStore.getState().setNoteListening();
      rec.onLevel((l) => useVoiceStore.getState().setNoteLevel(l));
      activeRecording = rec;
      startNotePreview(chatId, rec);
    } catch (err) {
      activeRecording = null;
      useUiStore.getState().pushError(errorCopy.failed('voice note'), { detail: err as Error });
      useVoiceStore.getState().endNote();
    }
  })();
}

/**
 * Commit the in-flight voice note: stop the mic, upload the clip to
 * `POST /api/voice/note` (the server transcribes it via the host's Whisper
 * and injects the turn), then echo the RETURNED transcript into the timeline.
 *
 * Echoing the HTTP-returned transcript — rather than a value the host streamed
 * over the audio WSS — is the real fix: the host streams back ONLY the
 * assistant reply, never a live echo of the user's own input, and the audio
 * plane is flaky on prod. Reuses the typed-input path (addLocalMessage) with a
 * localId, so the persisted `[voice • web]` copy reconciles against it by
 * content on replay (chatStore.stripVoicePrefix) instead of duplicating.
 */
export async function sendVoiceNote(): Promise<void> {
  const store = useVoiceStore.getState();
  const note = store.note;
  // A second commit (⏎ and the mic, key repeat) while one is uploading would
  // send the same note twice.
  if (!note || note.sending) return;
  const chatId = note.chatId;
  store.setNoteSending(true);
  const rec = activeRecording;
  activeRecording = null;
  endNotePreview();
  if (!rec) {
    // The gesture was released before the mic finished spinning up, so there is
    // no clip to send. Never drop a send silently; tell the user to hold longer.
    // (endNote also makes the still-in-flight start cancel its late recording —
    // it re-checks `note === null` once the mic is ready.)
    useUiStore
      .getState()
      .pushError(errorCopy.title('nothingRecorded'), { detail: 'Hold a beat longer' });
    // The turn is never going to be delivered, so the text this note lifted out
    // of the composer goes straight back into it (NO FALLBACK — a note that does
    // not send must not cost the user the words he had already typed).
    useVoiceStore.getState().restoreComposerText(chatId, note.prefix);
    useVoiceStore.getState().endNote();
    return;
  }
  // APPEAR LIVE (the user, patch/todo.md): drop the message bubble into the timeline
  // the INSTANT the user finishes speaking, in a live "Transcribing…" state, so
  // it shows immediately rather than only after the upload + Whisper round-trip
  // (a long dead gap on slow/train internet). The same bubble (keyed by localId)
  // fills in with the recognised text when the upload returns.
  const localId = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const chat = useChatStore.getState();
  chat.addTranscribingMessage(chatId, localId);
  try {
    const clip = await rec.stop();
    // The note is kept on the device before anything is sent, and goes through the road every waiting recording
    // takes: gone only when the server has it, taken up again after a kill or a dropped link, shown waiting with
    // Retry and Discard. `text` is the turn the server injected — the typed prefix plus the transcript; echoing
    // THAT lets the persisted `[voice • web]` copy reconcile by content instead of duplicating.
    const id = crypto.randomUUID();
    const bytes = new Uint8Array(await clip.arrayBuffer());
    await recordings.store.create({
      id,
      accountId: recordings.accountId(),
      startedAt: Date.now(),
      target: { kind: 'composer', id: chatId, label: 'Voice note' },
      sendAfter: false,
      landed: false,
      note: {
        localId: crypto.randomUUID(),
        chatId,
        prefix: note.prefix,
        format: 'wav',
        bytes: bytes.length,
      },
    });
    await recordings.store.append(id, bytesToSamples(bytes));
    watchNote(id, {
      // Fill (or, for an empty transcript, drop) the live bubble in place; the upload returned 200, so it never lingers.
      delivered: (text) => useChatStore.getState().resolveTranscription(chatId, localId, text),
      // Nothing is lost: the note and its typed prefix wait on the device, so the live bubble goes.
      failed: () => useChatStore.getState().cancelTranscription(chatId, localId),
    });
    await takeUpNow(id);
  } catch (err) {
    // NO orphaned live placeholder: remove the transcribing bubble and surface
    // the failure loudly (NO FALLBACK), never a silent stuck "Transcribing…".
    useChatStore.getState().cancelTranscription(chatId, localId);
    useUiStore.getState().pushError(errorCopy.failed('voice note'), { detail: err as Error });
    // The typed text rode along as the note's prefix and the turn never landed,
    // so it is owed back to the composer. Without this, a failed upload silently
    // eats a half-written message — the exact loss this change exists to stop
    // (Todoist: "erases the current content of text when you start a voice
    // note"). It is handed back BEFORE `endNote` in the `finally` below, which
    // deliberately does not clear it.
    useVoiceStore.getState().restoreComposerText(chatId, note.prefix);
  } finally {
    useVoiceStore.getState().endNote();
  }
}

/**
 * Tap (not hold) gesture: a press released quickly was NOT a press-and-hold —
 * promote the in-flight note to a Superwhisper-style sustained toggle session
 * (spec/07 ## Voice-input modes — mode 1, gesture b). The overlay stays up in
 * persistent LISTENING mode; the audio session keeps streaming; the user sends
 * with ⏎ (or by tapping the control again) and cancels with Esc. The audio
 * plane is identical to PTT — only the commit trigger differs — so there is
 * nothing to re-open; we just re-tag the gesture.
 */
export function promoteNoteToToggle(): void {
  const store = useVoiceStore.getState();
  if (!store.note) return;
  store.setNoteGesture('toggle');
}

/**
 * A press shorter than this is a "tap" (opens a sustained toggle session), not
 * a press-and-hold (release commits). Shared by every control that can start a
 * note — the composer/sidebar mic buttons and the ⌘; / ⌃Space hotkeys — so the
 * gesture means the same thing whichever one the user reached for.
 */
export const TAP_THRESHOLD_MS = 220;

/**
 * End a press-and-hold gesture that lasted `heldMs`: commit the note, or, if
 * the press was too short to be one, promote it to a sustained toggle session
 * (spec/07 ## Voice-input modes — mode 1).
 *
 * The keyboard hotkeys NEED the threshold as much as the mic buttons do. ⌘; is
 * a chord: it is struck and released in ~100ms, which is shorter than any
 * utterance. Committing on the bare keyup uploaded a ~100ms clip and the note
 * died instantly on a failed transcription — the hotkey could not be used at
 * all. Below the threshold the session therefore stays OPEN and keeps
 * listening; ⏎ commits it and esc drops it.
 *
 * Only a `ptt` note is ever committed here. A note already retagged `toggle` is
 * the user's open dictation session, and a keyup that arrives late (macOS does
 * not deliver one for a character key while ⌘ is held, so it lands whenever the
 * modifier is finally released) must not end it under them.
 */
export function releaseVoiceNoteHold(heldMs: number): void {
  const note = useVoiceStore.getState().note;
  if (!note || note.gesture !== 'ptt') return;
  if (heldMs < TAP_THRESHOLD_MS) {
    promoteNoteToToggle();
    return;
  }
  void sendVoiceNote();
}

/** Esc / abort: drop the note WITHOUT uploading the recorded clip. */
export function cancelVoiceNote(): void {
  activeRecording?.cancel();
  activeRecording = null;
  endNotePreview();
  // Cancelling the NOTE cancels the note, not the message the user had already
  // written. Anything the note carried as its prefix goes back to the composer.
  const note = useVoiceStore.getState().note;
  if (note) useVoiceStore.getState().restoreComposerText(note.chatId, note.prefix);
  // Clearing the note first also makes a still-in-flight start (notePrepare)
  // cancel its late recording (it checks `note === null` after the mic spins up).
  useVoiceStore.getState().endNote();
}

// --------------------------------------------------------------------------
// Mode 2 & 3 — voice call (persistent) / focus-follow
// --------------------------------------------------------------------------

/**
 * What every call button does: start a call on `chatId` the way the account's
 * `callMode` says (spec/07 § Two kinds of call). The mode is read here, once,
 * so no call button chooses for itself. Hands-free and a call with video are
 * voice agent sessions by their nature and use `startVoiceCall` directly.
 */
export async function startCall(chatId: string): Promise<void> {
  // A call live on another chat comes here instead of nothing happening (spec/07 § A call stays on its chat).
  if (callSurface.switchTo(chatId)) return;
  if (requirePreferences().callMode === 'direct') return startDirectCall(chatId);
  return startVoiceCall(chatId);
}

/**
 * Ask for a persistent bidirectional voice call on `chatId`. The call is the
 * host's record of it (spec/07 § A call is a record): once it comes back this
 * surface holds its line and opens it. A call already on the chat anywhere moves
 * here instead of starting a second.
 *
 * `mode` (spec/07 § Session modes) is what the session opens in: `call` is the
 * phone call, `waiting` is a call with gaps, `working` is the locked-phone mode
 * that stays open and silent until it has something to say. All three are the
 * SAME session; `setCallMode` moves between them without tearing anything down.
 */
export async function startVoiceCall(
  chatId: string,
  mode: AudioSessionMode = 'call',
  deps?: AudioSessionDeps,
  opts: { callReason?: string; video?: 'camera'; answers?: string } = {},
): Promise<void> {
  // A paused call holds no session (spec/07 § Pause): a new call replaces it.
  if (useVoiceStore.getState().call?.paused != null) endVoiceCall({ silent: true });
  const store = useVoiceStore.getState();
  // Already on a call: it stays on the chat it was started on, wherever the user goes.
  if (store.call) return;
  // spec/07 § Readiness — checked before dialling, so a missing key or engine
  // is an invitation to set it up and not a call that fails.
  if (
    !ensureVoiceReady(
      { feature: 'call', surface: mode === 'hands-free' ? 'hands-free' : 'call' },
      useChatStore.getState().chats[chatId]?.hostId,
    )
  ) {
    return;
  }
  // A video call on a voice agent that takes no video is refused before it dials, with why.
  if (opts.video !== undefined) {
    const support = videoSupport(requirePreferences().voiceAgent);
    if (!support.supported) {
      useUiStore
        .getState()
        .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
      return;
    }
  }
  store.endNote();
  store.setIntent({ mode });
  setLaunch({
    ...(deps !== undefined ? { deps } : {}),
    ...(opts.callReason !== undefined ? { callReason: opts.callReason } : {}),
    ...(opts.video !== undefined ? { video: opts.video } : {}),
  });
  callSurface.request(
    opts.answers === undefined
      ? { op: 'start', chatId, kind: 'agent' }
      : { op: 'accept', callId: opts.answers },
  );
}

/** Move the call another surface holds on `chatId` here (spec/07 § A call can move between devices). */
export function switchCallHere(chatId: string): void {
  const remote = remoteCallOnChat(useVoiceStore.getState().calls, chatId, mySurfaceId());
  if (remote !== undefined) callSurface.request({ op: 'move', callId: remote.callId });
}

/** End a call another surface holds. */
export function endRemoteCall(callId: string): void {
  callSurface.request({ op: 'end', callId });
}

/**
 * Move the open session between modes (spec/07 § Session modes): in place, except a call
 * the surface runs with the provider itself, which reopens as hands-free.
 */
export function setCallMode(next: AudioSessionMode): void {
  const store = useVoiceStore.getState();
  if (!store.call) return;
  if (store.call.mode === next) return;
  // A call this surface runs with OpenAI itself never has its mic pass the host, which is
  // where hands-free decides what is addressed (§ Session modes): hands-free opens as a
  // relayed call on the same chat instead.
  if (modeRequiresAddress(next) && store.session?.runsDirect?.()) {
    const chatId = store.call.chatId;
    endVoiceCall({ silent: true });
    void startVoiceCall(chatId, next);
    return;
  }
  store.setCallMode(next);
  quiet.heard();
  store.setCallUnaddressed(null);
  store.session?.setSessionMode(next);
}

export function toggleCallMute(): void {
  const store = useVoiceStore.getState();
  if (!store.call) return;
  const next = !store.call.muted;
  store.setCallMuted(next);
  store.session?.setMuted(next);
  setDirectCallMuted(next);
}

export function endVoiceCall(opts: { silent?: boolean } = {}): void {
  if (useVoiceStore.getState().call !== null && opts.silent !== true) playCallSound('ended');
  callSurface.endHeld();
}

// --------------------------------------------------------------------------
// Pause (spec/07 § Pause)
// --------------------------------------------------------------------------

/**
 * Pause the call: a soft hang-up. The line closes, so nothing listens and
 * nothing is billed, but the call stays on the bar to resume on the same chat.
 * The record says so to every device, and an agent's call rings rather than
 * speaking into it.
 */
export function pauseVoiceCall(reason: PauseReason = 'button'): void {
  if (!callSurface.pause(reason)) return;
  quiet.clear();
  playCallSound('paused');
}

/** Resume a paused call: the host puts it back to connecting, and the line is dialled afresh. */
export function resumeVoiceCall(): void {
  callSurface.resume();
}

/**
 * Headphones out pauses the call and back in resumes it (spec/07 § Pause). The
 * watch lasts as long as the call does — through a pause, since putting the
 * headphones back is what resumes it.
 */
let stopHeadphoneWatch: (() => void) | null = null;
/** The call's device lists and what it is on (callAudio), followed for as long as the call lasts. */
let stopDeviceWatch: (() => void) | null = null;
useVoiceStore.subscribe((s, prev) => {
  if (s.call !== null && prev.call === null) {
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (mediaDevices === undefined) return; // no audio devices at all: nothing to come or go
    stopDeviceWatch = watchCallDevices(mediaDevices);
    stopHeadphoneWatch = watchCallHeadphones({
      mediaDevices,
      onGone: () => {
        logCall('call output device gone: pausing');
        pauseVoiceCall('headphones');
      },
      onBack: () => {
        logCall('call output device back');
        if (useVoiceStore.getState().call?.paused === 'headphones') resumeVoiceCall();
      },
    });
  } else if (s.call === null && prev.call !== null) {
    stopHeadphoneWatch?.();
    stopHeadphoneWatch = null;
    stopDeviceWatch?.();
    stopDeviceWatch = null;
    quiet.clear();
    stopCallVideo();
  }
});
