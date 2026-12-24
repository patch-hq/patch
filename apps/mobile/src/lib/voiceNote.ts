// Voice-note overlay backend (spec/07 § End-to-end voice transport — "Voice
// note (single utterance)", Mobile).
//
// On mobile a note does NOT commit via a per-frame streaming PCM tap. A note is
// recorded locally with expo-audio and, on the gesture-end commit, uploaded as ONE
// m4a file to `POST /api/voice/note`. The server hands the clip to the host
// (the Whisper owner) via `patch.voice_note.transcribe_request`, then injects
// the transcript as the chat's next user turn tagged
// `source: { kind: 'voice-app', surfaceKind: 'mobile' }` — the reply streams
// back into the timeline over the main WS.
//
// WHY UPLOAD, NOT WSS-STREAM: the earlier streaming rewrite depended on the
// brand-new `PatchVoiceMic` native module AND on the host emitting live STT
// partials — but the production Groq backend is NOT streaming (whisper.ts:
// "Streaming partials are out-of-scope"), so the live transcript was always
// blank, and a quick hold/release raced the async WSS-open so `session_start` /
// `session_end` were never sent and the note SILENTLY vanished (worst on the
// Manager raised-tab, the fastest gesture). The upload path has no such race
// (the recording is captured locally and flushed on release) and no dependence
// on the unproven native mic. NO FALLBACK: a failed record/upload is surfaced
// loudly, never a silent no-op.
//
// IMPORTANT: the overlay MUST appear the instant the gesture fires. Mic
// permission + expo-audio prepare are async (seconds on a loaded device, or
// reject), so we flip the store FIRST — synchronously — to mount the overlay,
// THEN prepare/start recording in the background.

import { AudioModule, RecordingPresets, type AudioRecorder } from 'expo-audio';
import { Keyboard } from 'react-native';
import { useVoiceStore, type VoiceNoteMode } from '../stores/voiceStore';
import { useUiStore } from '../stores/uiStore';
import { useChatStore } from '@patch/client';
import { ensurePermission } from './permissionGate';
import { ensureDictationReady } from './voiceReadiness';
import { startMicCapture, stopMicCapture } from './voiceMic';
import { startDictationPreview, type DictationPreview } from './dictationPreview';
import { errorCopy } from '@patch/wire';
import * as FileSystem from 'expo-file-system/legacy';
import { randomUUID } from 'expo-crypto';
import { bytesToSamples, type RecordingMeta } from '@patch/client';
import { base64ToBytes } from './base64';
import { recordings } from './recordings';
import { sendKeptNote, type DictationTarget } from './dictationSession';

let _recording: AudioRecorder | null = null;
// Live-words leg (spec/07 § Live transcript): an audio session opened alongside
// the recording, fed by a second mic tap, always closed as cancelled. The clip
// upload stays the authoritative transcript; this only lets the user watch
// their words appear. Its failure is surfaced and never ends the note.
let _preview: DictationPreview | null = null;

function startNotePreview(chatId: string, gen: number): void {
  const preview = startDictationPreview(
    chatId,
    (text) => {
      if (gen === _noteGen && _preview === preview) {
        useVoiceStore.getState().setVoiceNotePartial(text);
      }
    },
    // Optional beside the note's clip (spec/07 § Dictation into the composer): logged, not shown.
    (m) => console.error(`[patch-voice] no live words: ${m}`),
  );
  _preview = preview;
  startMicCapture(
    (pcm) => preview.push(pcm),
    (m) => console.error(`[patch-voice] no live words: ${m}`),
  ).catch((e: unknown) => {
    console.error(`[patch-voice] no live words: ${(e as Error).message}`);
  });
}

function stopNotePreview(): void {
  if (!_preview) return;
  _preview.stop();
  _preview = null;
  void stopMicCapture().catch((e: Error) =>
    console.warn(`[patch-voice] note preview mic not stopped: ${e.message}`),
  );
}
// Resolves when the async prepare/start settles (recording live, superseded, or
// failed). `endVoiceNote` AWAITS this so a quick hold-release still catches the
// recording instead of racing past a half-prepared mic (the old silent no-op).
let _prepare: Promise<void> | null = null;
// Bumped each time a note starts; a stale async prepare (or a release that
// arrives before prepare finished) checks it and bails without clobbering a
// newer note.
let _noteGen = 0;
/** An `endVoiceNote` is waiting to take the recording (see there). */
let _taking = false;
/** A Cancel arrived while a send was still waiting for the recording. */
let _cancelWhileTaking = false;

export function startVoiceNote(chatId: string, mode: VoiceNoteMode = 'tap'): void {
  // 0) A note on a dictation backend this chat's host has no key for would be
  // recorded and then refused on upload — say so at the press instead.
  if (!ensureDictationReady(chatId)) return;
  // 1) Mount the overlay synchronously — no await before this point.
  const gen = ++_noteGen;
  // The recording overlay is a VOICE surface — never leave the composer's soft
  // keyboard up over it (spec/15 § Voice states). Dismiss it as recording begins.
  Keyboard.dismiss();
  useVoiceStore.getState().startVoiceNote(chatId, mode);
  // Diagnostic (surfaces in logcat as ReactNativeJS) — proves the gesture
  // handler fired and the overlay state flipped synchronously.
  console.log(`[patch-voice] note start chatId=${chatId} mode=${mode} overlay=recording`);

  // 2) Prepare + start recording in the background.
  _prepare = (async () => {
    if (!(await ensurePermission('microphone'))) throw new Error('mic permission denied');
    if (gen !== _noteGen) return; // released/replaced during permission prompt
    // No audio mode (setAudioModeAsync): on Android it turns the speakerphone on and leaves
    // a communication-route client registered after the recording.
    const rec = new AudioModule.AudioRecorder(RecordingPresets.HIGH_QUALITY);
    await rec.prepareToRecordAsync();
    rec.record();
    if (gen !== _noteGen) {
      // Released during prepare — tear the just-started recording down.
      await rec.stop().catch(() => undefined);
      return;
    }
    _recording = rec;
    console.log('[patch-voice] note recording live (expo-audio AudioRecorder)');
    startNotePreview(chatId, gen);
  })();
  _prepare.catch((e: unknown) => {
    if (gen !== _noteGen) return;
    stopNotePreview();
    useVoiceStore.getState().endVoiceNote();
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
  });
}

/**
 * `onPressOut` handler for the hold-to-talk callers (Voice tab, chat-row mic,
 * Manager row, composer mic): send the note IFF it was started by a press-and-
 * HOLD (mode `hold`) for this chat. A tap-started (mode `tap`) note is untouched
 * — it sends via a second tap / the overlay Send, never on finger-release.
 */
export function releaseVoiceNoteIfHeld(chatId: string): void {
  const st = useVoiceStore.getState();
  if (
    st.voiceNoteChatId === chatId &&
    st.voiceNoteState === 'recording' &&
    st.voiceNoteMode === 'hold'
  ) {
    void endVoiceNote(true);
  }
}

/**
 * End the note. `send` stops the recording and uploads the clip to
 * `POST /api/voice/note` (the server injects the transcript as one user turn,
 * whose reply streams into the timeline); `!send` discards it. A sent note
 * that transcribed to words leaves the overlay showing them (state `done`);
 * every other outcome clears it — even if released before the recording
 * finished preparing.
 *
 * NO SILENT NO-OP: if `send` is requested but nothing was captured (e.g. the
 * gesture was released faster than the mic could spin up), the user is told.
 */
export async function endVoiceNote(send: boolean): Promise<void> {
  // A release and the overlay's Send can both land before the mic is ready.
  // Only the first may take the recording; the second would find it gone and
  // toast "nothing recorded" over an upload that is in flight.
  // But a Cancel among them wins: nobody meant that note to go.
  if (_taking) {
    if (!send) _cancelWhileTaking = true;
    return;
  }
  const chatId = useVoiceStore.getState().voiceNoteChatId;
  // Wait for a still-in-flight prepare so a quick tap/hold-release still has a
  // recording to send (the fix for the vanished-note race). A failed prepare
  // already toasted + cleared the overlay in startVoiceNote.
  const prep = _prepare;
  _taking = true;
  let rec: AudioRecorder | null;
  try {
    if (prep) await prep.catch(() => undefined);
    rec = _recording;
    _recording = null;
    _prepare = null;
  } finally {
    _taking = false;
  }
  if (_cancelWhileTaking) {
    _cancelWhileTaking = false;
    send = false;
  }
  stopNotePreview();
  useVoiceStore.getState().setVoiceNotePartial('');

  if (!rec) {
    // Prepare failed (already surfaced) or the gesture was released before the
    // mic spun up. Never drop a send silently.
    if (send) {
      useUiStore
        .getState()
        .pushError(errorCopy.title('nothingRecorded'), { detail: 'Hold a beat longer' });
      console.log('[patch-voice] note commit had NO recording (released before mic ready)');
    }
    useVoiceStore.getState().endVoiceNote();
    return;
  }

  if (!send) {
    await rec.stop().catch(() => undefined);
    useVoiceStore.getState().endVoiceNote();
    console.log('[patch-voice] note cancelled');
    return;
  }

  useVoiceStore.getState().setVoiceNoteState('sending');
  let uri: string | null = null;
  try {
    await rec.stop();
    uri = rec.uri;
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    useVoiceStore.getState().endVoiceNote();
    return;
  }
  if (!uri || !chatId) {
    useUiStore.getState().pushError(errorCopy.title('nothingRecorded'));
    useVoiceStore.getState().endVoiceNote();
    return;
  }

  // The clip is kept on the phone before it is sent, and goes only once the server has it (spec/07 § Nothing
  // said is lost); the dictation session sends it, and sends it again after a failure or a kill.
  console.log(`[patch-voice] note keeping clip chatId=${chatId} uri=${uri}`);
  const meta: RecordingMeta<DictationTarget> = {
    id: randomUUID(),
    accountId: recordings.accountId(),
    startedAt: Date.now(),
    target: { key: chatId, draft: false, label: 'Voice note' },
    sendAfter: false,
    landed: false,
  };
  try {
    const bytes = base64ToBytes(
      await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }),
    );
    meta.note = { localId: randomUUID(), chatId, prefix: '', format: 'm4a', bytes: bytes.length };
    await recordings.store.create(meta);
    await recordings.store.append(meta.id, bytesToSamples(bytes));
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    useVoiceStore.getState().endVoiceNote();
    return;
  }
  const sent = await sendKeptNote(meta, {
    delivered: (transcript) => showDelivered(chatId, transcript),
    failed: () => useVoiceStore.getState().endVoiceNote(),
  });
  if (!sent) {
    useUiStore.getState().pushError(errorCopy.title('notSent'), {
      detail: 'Another recording has the microphone; the note is kept and sent after it',
    });
    useVoiceStore.getState().endVoiceNote();
  }
}

/** The note was sent: show what was heard, in the chat and in the overlay. */
function showDelivered(chatId: string, transcript: string): void {
  const text = transcript.trim();
  if (text) {
    const localId = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const chat = useChatStore.getState();
    chat.addLocalMessage(chatId, text, localId, undefined, {
      dedupeAgainstPersisted: true,
    });
  }
  // Leave the overlay up showing what was heard, in full (spec/15 § Voice
  // states) — the overlay clears itself after a reading pause, or on its
  // close control. A note that a newer one has already replaced is left
  // alone. An empty transcript has nothing to show, so it just closes.
  const st = useVoiceStore.getState();
  if (st.voiceNoteChatId !== chatId || st.voiceNoteState !== 'sending') return;
  if (!text) {
    // Never a silent close: a note that heard nothing says so.
    useUiStore.getState().pushError(errorCopy.title('nothingHeard'));
    st.endVoiceNote();
    return;
  }
  st.setVoiceNoteTranscript(text);
  st.setVoiceNoteState('done');
}
