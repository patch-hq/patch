// Voice-note overlay backend (spec/07 § End-to-end voice transport — "Voice
// note (single utterance)", Mobile).
//
// A note is recorded the way a dictation is: the shared capture (`createCapture`, the native microphone) writes
// 16 kHz PCM into the phone's recording store as it is made (`startRecordingLog`), so a note killed while it is
// being recorded keeps everything up to the last second and is taken up at the next launch like a cut-off
// dictation: read into words that wait in the chat's input, never sent, because Send was never pressed. On Send the
// recording is marked as a note (its localId and chat) and sent whole to `POST /api/voice/note` as a WAV made from
// that PCM; the server hands it to the host, injects the transcript as the chat's next user turn tagged
// `source: { kind: 'voice-app', surfaceKind: 'mobile' }`, and the recording goes once the server has it.
// The same capture feeds the live words (a preview socket), so the note needs one microphone, not two.
//
// NO FALLBACK: a failed record or upload is surfaced loudly, never a silent no-op.
//
// IMPORTANT: the overlay MUST appear the instant the gesture fires. Mic
// permission and the microphone opening are async (seconds on a loaded device, or
// reject), so we flip the store FIRST — synchronously — to mount the overlay,
// THEN prepare/start recording in the background.

import { Keyboard } from 'react-native';
import { useVoiceStore, type VoiceNoteMode } from '../stores/voiceStore';
import { useUiStore } from '../stores/uiStore';
import { useChatStore } from '@patch/client';
import { ensurePermission } from './permissionGate';
import { ensureDictationReady } from './voiceReadiness';
import { startDictationPreview, type DictationPreview } from './dictationPreview';
import { errorCopy } from '@patch/wire';
import { randomUUID } from 'expo-crypto';
import { startRecordingLog, type RecordingLog, type RecordingMeta } from '@patch/client';
import { createCapture, SAMPLE_RATE, type Capture } from './dictationCapture';
import { deriveChatTitle } from './labels';
import { recordings, roomToRecord } from './recordings';
import {
  holdRecording,
  resumeRecordings,
  sendKeptNote,
  type DictationTarget,
} from './dictationSession';

/**
 * The longest note that is recorded. The recording goes up as a WAV of 32 KB a second, and the server refuses an
 * upload over 25 MiB (`MAX_UPLOAD_BYTES`, `MAX_CLIP_BYTES`): 13 minutes is 25 MB with room to spare.
 */
export const MAX_NOTE_SECONDS = 13 * 60;

/** The note being recorded: the shared capture, the copy it writes on the phone, and the live-words leg beside it. */
interface Recording {
  capture: Capture;
  log: RecordingLog<DictationTarget>;
  meta: RecordingMeta<DictationTarget>;
  /** Live words (spec/07 § Live transcript): a preview session fed by the same frames. Optional beside the note: its failure is logged, never ends it. */
  preview: DictationPreview | null;
  release: () => void;
  /** Samples recorded so far. */
  samples: number;
}
let _recording: Recording | null = null;

function startNotePreview(chatId: string, gen: number): DictationPreview {
  const preview: DictationPreview = startDictationPreview(
    chatId,
    (text) => {
      if (gen === _noteGen && _recording?.preview === preview) {
        useVoiceStore.getState().setVoiceNotePartial(text);
      }
    },
    (m) => console.error(`[patch-voice] no live words: ${m}`),
  );
  return preview;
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

/** Throw away a note's copy on the phone: it was cancelled, or held nothing worth keeping, and that is said. */
async function dropRecording(rec: Recording): Promise<void> {
  rec.release();
  try {
    await rec.log.end();
    await recordings.store.remove(rec.meta.id);
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
  }
}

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
  console.log(`[patch-voice] note start chatId=${chatId} mode=${mode} overlay=recording`);

  // 2) Prepare + start recording in the background. There is one microphone: a note's opens only after the one
  // before it has let go.
  const before = _prepare;
  _prepare = (async () => {
    await before?.catch(() => undefined);
    if (!(await ensurePermission('microphone'))) throw new Error('mic permission denied');
    if (gen !== _noteGen) return; // released/replaced during permission prompt
    // A note that was never ended (its press was replaced) is cut off here, and kept.
    if (_recording) await stopRecording(_recording, true);
    const row = useChatStore.getState().chats[chatId];
    const meta: RecordingMeta<DictationTarget> = {
      id: randomUUID(),
      accountId: recordings.accountId(),
      startedAt: Date.now(),
      target: { key: chatId, draft: false, label: row ? deriveChatTitle(row) : 'This chat' },
      sendAfter: false,
      landed: false,
    };
    const release = holdRecording(meta.id);
    const log = startRecordingLog(recordings.store, meta, (e) =>
      useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e }),
    );
    const rec: Recording = {
      log,
      meta,
      release,
      preview: null,
      samples: 0,
      capture: createCapture(
        (m) => {
          // The microphone failed: what was recorded is kept and read like a cut-off dictation.
          useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: m });
          void cutOff(rec, gen);
        },
        (pcm) => {
          log.write(pcm);
          rec.preview?.push(pcm);
          rec.samples += pcm.length;
          if (rec.samples >= MAX_NOTE_SECONDS * SAMPLE_RATE && _recording === rec) {
            // Longer would be refused by the server's upload limit and never send: it goes now, and that is said.
            useUiStore.getState().pushError(errorCopy.title('noteAtLongest'), {
              detail: `Sent at ${MAX_NOTE_SECONDS / 60} minutes`,
            });
            void endVoiceNote(true);
          }
        },
      ),
    };
    _recording = rec;
    rec.preview = startNotePreview(chatId, gen);
    await rec.capture.open();
    if (gen !== _noteGen) {
      // Replaced while the microphone was opening: it is let go, and the recording goes with the note.
      await stopRecording(rec, false);
      return;
    }
    console.log('[patch-voice] note recording live (shared capture)');
    // Too little room to keep it: refused, and said, as soon as the phone has answered.
    void roomToRecord().then(
      (room) => {
        if (room || _recording !== rec) return;
        void endVoiceNote(false);
        useUiStore.getState().pushError(errorCopy.title('noRoomToRecord'), {
          detail: 'Free some space on the phone and try again',
        });
      },
      (e: Error) =>
        useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e }),
    );
  })();
  _prepare.catch((e: unknown) => {
    if (gen !== _noteGen) return;
    if (_recording) void cutOff(_recording, gen);
    else useVoiceStore.getState().endVoiceNote();
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
  });
}

/** Stop a note's microphone and let go of it: `keep` leaves what was recorded to be read like a cut-off dictation, otherwise it is thrown away. */
async function stopRecording(rec: Recording, keep: boolean): Promise<void> {
  rec.preview?.stop();
  await rec.capture.stop(false);
  if (_recording === rec) _recording = null;
  if (keep) {
    rec.release();
    await rec.log.end().catch(() => undefined);
  } else await dropRecording(rec);
}

/** A note ended by a failure: the overlay closes, and what was recorded is read now as a dictation cut off. */
async function cutOff(rec: Recording, gen: number): Promise<void> {
  await stopRecording(rec, true);
  if (gen === _noteGen) useVoiceStore.getState().endVoiceNote();
  await resumeRecordings();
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
 * End the note. `send` stops the recording and sends it to `POST /api/voice/note` (the server injects the
 * transcript as one user turn, whose reply streams into the timeline); `!send` discards it. A sent note that
 * transcribed to words leaves the overlay showing them (state `done`); every other outcome clears it — even if
 * released before the recording finished preparing.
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
  let rec: Recording | null;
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
  rec?.preview?.stop();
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
    await rec.capture.stop(false);
    await dropRecording(rec);
    useVoiceStore.getState().endVoiceNote();
    console.log('[patch-voice] note cancelled');
    return;
  }

  useVoiceStore.getState().setVoiceNoteState('sending');
  try {
    await rec.capture.stop(true);
  } catch (e) {
    // What was recorded stays on the phone and is read at the next launch like a cut-off dictation.
    rec.release();
    await rec.log.end().catch(() => undefined);
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    useVoiceStore.getState().endVoiceNote();
    return;
  }
  const clip = rec.capture.clip();
  if (!(clip instanceof Int16Array)) {
    // Nothing worth sending was recorded, and that is said; its copy goes.
    await dropRecording(rec);
    useUiStore
      .getState()
      .pushError(
        errorCopy.title(clip.kind === 'too-short' ? 'tooShort' : 'nothingRecorded'),
        clip.kind === 'too-short' ? { detail: `${(clip.ms / 1000).toFixed(1)}s` } : undefined,
      );
    useVoiceStore.getState().endVoiceNote();
    return;
  }
  if (!chatId) {
    await dropRecording(rec);
    useUiStore.getState().pushError(errorCopy.title('nothingRecorded'));
    useVoiceStore.getState().endVoiceNote();
    return;
  }

  // The recording is on the phone already; Send marks it as a note, and it goes only once the server has it
  // (spec/07 § Nothing said is lost). The dictation session sends it, and again after a failure or a kill.
  console.log(`[patch-voice] note keeping clip chatId=${chatId} samples=${clip.length}`);
  const note = {
    localId: randomUUID(),
    chatId,
    prefix: '',
    format: 'pcm' as const,
    bytes: clip.length * 2,
  };
  const meta: RecordingMeta<DictationTarget> = { ...rec.meta, note };
  try {
    await rec.log.end();
    await recordings.store.patch(meta.id, { note });
  } catch (e) {
    rec.release();
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    useVoiceStore.getState().endVoiceNote();
    return;
  }
  rec.release();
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
