// The dictation in flight (spec/07 § Dictation into the composer). The
// recording belongs to the app, not to the composer that started it: leaving
// the chat does not end it, and its words land in the input they were
// dictated into. One at a time — a microphone is one microphone — and this
// module is the only thing that starts the engine.
//
//   start ─▶ listening ─stop▶ transcribing ─▶ settle ─▶ (ended)
//                                      └ failed read ─▶ error ─retry▶ transcribing
// A Send pressed on the way waits in the transcript as a row, through a failed read too, and is sent
// once, when the words have landed.
//   cancel, from any state, ends it and drops whatever is still in flight.
//
// Every way a dictation can end — the engine's outcome, the engine's own
// error, a throw — goes through `settle`, which acts only if its dictation is
// still the current one. That one check is what keeps a late result from a
// cancelled dictation, or a second report from the same one, from landing.

import { randomUUID } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import {
  createDeviceStore,
  dropUnread,
  keepUnread,
  readFailure,
  samplesToBytes,
  useUnreadReads,
  type UnreadRead,
  startRecordingLog,
  type NoteFacts,
  type RecordingLog,
  type RecordingMeta,
} from '@patch/client';
import { api } from '../api/rest';
import { encodeBase64, encodePcm16Wav } from './pcmWav';
import { errorCopy, voiceFailureOf, type SurfaceFailure } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';
import { pushVoiceError } from './voiceErrors';
import {
  clearTranscribing,
  sendLandedDraft,
  showTranscribing,
  updateTranscribing,
} from './dictatedSend';
import {
  startDictation,
  transcribeReading,
  type DictationEngine,
  type DictationHandle,
  type DictationOutcome,
} from './dictation';
import { readingOf, type Reading } from '@patch/wire/recording-pieces';
import { MIN_UTTERANCE_MS, SAMPLE_RATE } from './dictationCapture';
import { recordings, roomToRecord } from './recordings';
import { landDictatedWords, wordSinkFor, type WordPlace } from './dictationWords';

export interface DictationTarget {
  /** The composer's draft key: a chat's id, or the new-chat draft's id; `pad:<id>` for a Pad. */
  key: string;
  /** The words are going into an unsent new-chat draft, not a chat. */
  draft: boolean;
  /** The words are going into this Pad's editor. */
  padId?: string;
  /** What the words are going into, for the pill: the chat's or Pad's name. */
  label: string;
}

type Phase = 'listening' | 'transcribing' | 'error';

export interface DictationSession {
  id: number;
  target: DictationTarget;
  phase: Phase;
  /** Live words heard so far; '' until there are some. */
  partial: string;
  /** Why the live words stopped, while the recording goes on; null while they are whole. */
  notice: string | null;
  /** Why a kept recording is waiting (phase 'error'). */
  error: string | null;
  /** The recording that could not be read, kept for `retry`. */
  reading: Reading | null;
  /** When the recording began (ms), so an input that shows it later shows its real length. */
  startedAt: number;
  /** Send was pressed: send once the words have landed. */
  sendAfter: boolean;
  /** The transcript row standing in for that turn until its words land. */
  row: string | null;
  /** A message editor's words have nowhere to go once it is gone, so it never echoes a send. */
  editor: boolean;
  handle: DictationHandle | null;
  /** The copy of the recording kept on the phone; `log` is null once it is only being read again. */
  recording: {
    id: string;
    log: RecordingLog<DictationTarget> | null;
    /** A voice note's facts: it is uploaded as it is, not read into words. */
    note?: NoteFacts;
  } | null;
}

interface State {
  session: DictationSession | null;
  /** How many composers are on screen for each key. */
  shown: Record<string, number>;
}

export const useDictationSessionStore = createDeviceStore<State>(
  'the microphone session of this device',
  () => ({
    session: null,
    shown: {},
  }),
);

const store = useDictationSessionStore;
let nextId = 1;

function current(id: number): DictationSession | null {
  const s = store.getState().session;
  return s?.id === id ? s : null;
}

function patch(id: number, change: Partial<DictationSession>): void {
  store.setState((st) => (st.session?.id === id ? { session: { ...st.session, ...change } } : st));
}

/** Live words show where the dictation is: in the input, or in its row once Send is pressed. */
function hear(id: number, partial: string): void {
  patch(id, { partial });
  const s = current(id);
  if (s && s.row !== null) updateTranscribing(s.target.key, s.row, partial);
}

type Ending =
  | DictationOutcome
  | { kind: 'engine-error'; failure: SurfaceFailure }
  | { kind: 'threw'; error: Error };

const toast = (title: ReturnType<typeof errorCopy.title>, detail?: string | Error): void =>
  useUiStore.getState().pushError(title, detail === undefined ? undefined : { detail });

/** A dictation failure as a toast: a host's coded error says what to do; anything else is its own sentence under `title`. */
function toastFailure(title: ReturnType<typeof errorCopy.title>, failure: SurfaceFailure): void {
  if (typeof failure === 'string') toast(title, failure);
  else pushVoiceError(failure);
}

/** The session is over and no words come of it now: the input that was waiting for them is told. */
function endWithoutWords(s: DictationSession): void {
  store.setState({ session: null });
  wordSinkFor(s.target.key)?.none?.();
}

function dropRow(s: DictationSession): void {
  if (s.row !== null) clearTranscribing(s.target.key, s.row);
}

/**
 * What a recording that could not be read is, for the screens: `useUnreadReads` is the one owner. Retry reads it
 * again (from the phone's copy, in order with any other), Discard throws it away with its Send row, and a Send
 * pressed meanwhile is kept with the recording.
 */
function unreadEntry(
  s: DictationSession,
  rec: NonNullable<DictationSession['recording']>,
  state: UnreadRead['state'],
): UnreadRead {
  const clearRow = (): void => {
    if (s.row !== null) clearTranscribing(s.target.key, s.row);
  };
  return {
    id: rec.id,
    label: s.target.label,
    target: s.target.key,
    ...(s.row !== null ? { row: s.row } : {}),
    state,
    retry: () => {
      dropUnread(rec.id);
      clearRow();
      void resumeRecordings();
    },
    discard: () => {
      dropUnread(rec.id);
      clearRow();
      void removeAudio(rec.id).then((removed) => (removed ? resumeRecordings() : undefined));
    },
    sendWhenRead: () => {
      void recordings.store.patch(rec.id, { sendAfter: true }).then(() => {
        useUnreadReads.getState().reads[rec.id]?.retry();
      });
    },
  };
}

/**
 * A read that failed leaves the one session: the recording stays on the phone and the next one is not held up by it.
 * The failure is said, and carried on from, by `useUnreadReads` alone.
 */
async function unread(s: DictationSession, cause: unknown): Promise<void> {
  if (store.getState().session?.id === s.id) endWithoutWords(s);
  const rec = s.recording;
  if (!rec) {
    // Nothing on the phone to read again: said, not kept as though it could be.
    dropRow(s);
    toast(errorCopy.title('recordingFailed'), 'There is no recording on the phone to read again');
    return;
  }
  await rec.log?.end().catch(() => undefined);
  keepUnread(unreadEntry(s, rec, readFailure(cause)));
}

/**
 * The audio of a recording goes through here and nowhere else (spec/07 § Nothing said is lost): its words have
 * landed, the person threw it away, or it was read and holds no speech, which is said. No ending of a dictation
 * removes it by itself.
 */
async function removeAudio(recordingId: string): Promise<boolean> {
  try {
    await recordings.store.remove(recordingId);
    return true;
  } catch (e) {
    // Said once. The chain stops here: taking up the next recording (or this one again) would repeat the failure.
    toast(errorCopy.title('recordingFailed'), e as Error);
    return false;
  }
}

// Dictations whose recording is being read instead of their engine's words.
const takenUp = new Set<number>();

/** The one way a dictation ends. Says why when there are no words; never a silent no-op. */
async function settle(id: number, ending: Ending): Promise<void> {
  const s = current(id);
  if (!s) return;
  let land: { words: string; where: WordPlace } | null = null;
  // A no-text outcome still sends what was typed: Send was pressed.
  let sends = false;
  // `empty`: the recording holds no speech and that is said, so its audio goes. `read`: the words did not come
  // from the engine, so what the device holds is read instead.
  let nothing = false;
  switch (ending.kind) {
    case 'text':
      land = { words: ending.text, where: 'caret' };
      sends = true;
      break;
    case 'no-audio':
      toast(errorCopy.title('nothingRecorded'), 'The mic never started');
      sends = nothing = true;
      break;
    case 'too-short':
      toast(errorCopy.title('tooShort'), `${(ending.ms / 1000).toFixed(1)}s`);
      sends = nothing = true;
      break;
    case 'no-speech':
      toast(errorCopy.title('nothingHeard'));
      sends = nothing = true;
      break;
    case 'failed':
      await unread(s, ending.cause);
      await resumeRecordings();
      return;
    case 'partial':
    case 'engine-error':
    case 'threw':
    case 'discarded':
      // Whatever the engine heard or failed to hear, the recording is what was said: it is read instead.
      // An engine that fails and then reports its failure again has the recording read once.
      if (takenUp.has(id)) return;
      takenUp.add(id);
      if (ending.kind === 'partial') toastFailure(errorCopy.failed('dictation'), ending.reason);
      else if (ending.kind === 'engine-error')
        toastFailure(errorCopy.failed('dictation'), ending.failure);
      else if (ending.kind === 'threw') {
        const coded = voiceFailureOf(ending.error);
        if (coded) pushVoiceError(coded);
        else toast(errorCopy.failed('transcription'), ending.error);
      }
      return readStored(id);
  }
  dropRow(s);
  if (land) store.setState({ session: null });
  else endWithoutWords(s);
  const rec = s.recording;
  try {
    await rec?.log?.end();
  } catch (e) {
    toast(errorCopy.title('recordingFailed'), e as Error);
  }
  if (land) {
    // The words go where they are going first, and only then is the audio let go: a kill in between puts
    // them in twice (the person can see that and delete them), never none.
    try {
      landDictatedWords(s.target, land.words, land.where);
    } catch (e) {
      toast(errorCopy.failed('dictation'), e as Error);
      return;
    }
  }
  let removed = true;
  if (rec && (land || nothing)) {
    // Marked too when it held no speech, so a removal that fails is never read (and paid for) again.
    await keepFact(rec, { landed: true });
    removed = await removeAudio(rec.id);
  }
  if (sends && s.sendAfter) submit(s.target);
  if (removed) await resumeRecordings();
}

/** Read what the device holds of the dictation's recording: the way any ending that is not words is read. */
async function readStored(id: number): Promise<void> {
  const s = current(id);
  const rec = s?.recording;
  if (!s || !rec) return;
  if (rec.note) return sendNote(id);
  let pcm: Int16Array;
  try {
    await rec.log?.end();
    pcm = await recordings.store.read(rec.id);
  } catch (e) {
    // The audio stays where it is, and the next launch or the end of the next dictation reads it.
    toast(errorCopy.title('recordingFailed'), e as Error);
    dropRow(s);
    endWithoutWords(s);
    return;
  }
  if (pcm.length === 0) {
    // Nothing was ever recorded, and what went wrong has been said: there is no audio to keep.
    dropRow(s);
    endWithoutWords(s);
    if (await removeAudio(rec.id)) await resumeRecordings();
    return;
  }
  if (pcm.length < (MIN_UTTERANCE_MS / 1000) * SAMPLE_RATE) {
    await settle(id, { kind: 'too-short', ms: (pcm.length / SAMPLE_RATE) * 1000 });
    return;
  }
  patch(id, { phase: 'error', reading: readingOf(pcm), error: null, handle: null });
  await retry();
}

/** Change a fact of the kept recording, in order with its writes while it is still being made. */
async function keepFact(
  rec: NonNullable<DictationSession['recording']>,
  change: Parameters<RecordingLog<DictationTarget>['patch']>[0],
): Promise<void> {
  if (rec.log) rec.log.patch(change);
  else await recordings.store.patch(rec.id, change);
}

/** A kept recording becomes the session, to be read (or, for a voice note, sent) again. */
function takeUp(meta: RecordingMeta<DictationTarget>): number {
  const id = nextId++;
  store.setState({
    session: {
      id,
      target: meta.target,
      phase: 'transcribing',
      partial: '',
      notice: null,
      error: null,
      reading: null,
      startedAt: meta.startedAt,
      sendAfter: meta.sendAfter,
      row: meta.sendAfter && !meta.target.draft ? showTranscribing(meta.target.key, '') : null,
      editor: false,
      handle: null,
      recording: { id: meta.id, log: null, ...(meta.note ? { note: meta.note } : {}) },
    },
  });
  return id;
}

/** What a voice note's overlay does with the outcome of the note it just recorded; a note taken up later has none. */
export interface NoteHooks {
  delivered(transcript: string): void;
  failed(): void;
}
const noteHooks = new Map<string, NoteHooks>();

/**
 * A voice note kept on the phone is sent as it is, under the localId it was kept with: the server treats a
 * note sent again as the same turn. Gone only once the server has it.
 */
async function sendNote(id: number): Promise<void> {
  const rec = current(id)?.recording;
  const note = rec?.note;
  if (!rec || !note) return;
  patch(id, { phase: 'transcribing', error: null });
  let transcript: string | Error;
  const uri = `${FileSystem.cacheDirectory}note-${note.localId}.${note.format === 'pcm' ? 'wav' : note.format}`;
  try {
    const stored = await recordings.store.read(rec.id);
    // A note recorded the way a dictation is holds the recording itself; one kept by an older build holds its file.
    const pcm = note.format === 'pcm';
    const bytes = pcm ? encodePcm16Wav(stored, SAMPLE_RATE) : samplesToBytes(stored, note.bytes);
    const format = pcm ? 'wav' : note.format;
    await FileSystem.writeAsStringAsync(uri, encodeBase64(bytes), {
      encoding: FileSystem.EncodingType.Base64,
    });
    transcript = (
      await api.voiceNote(
        note.chatId,
        { name: `voice-note.${format}`, source: { uri, mimeType: `audio/${format}` } },
        note.prefix,
        note.localId,
      )
    ).transcript;
  } catch (e) {
    transcript = e as Error;
  } finally {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }
  const live = current(id);
  const hooks = noteHooks.get(rec.id);
  if (!live) {
    // Set aside or discarded while it was on its way: the overlay lets go, and the recording (if it is still
    // there) is sent again later under the same localId.
    hooks?.failed();
    noteHooks.delete(rec.id);
    return;
  }
  if (transcript instanceof Error) {
    await unread(live, transcript);
    hooks?.failed();
    noteHooks.delete(rec.id);
    await resumeRecordings();
    return;
  }
  noteHooks.delete(rec.id);
  store.setState({ session: null });
  // Said here, not by the overlay: a note taken up after a restart has no overlay.
  if (transcript.trim() === '') toast(errorCopy.title('nothingHeard'));
  hooks?.delivered(transcript);
  await keepFact(rec, { landed: true });
  if (await removeAudio(rec.id)) await resumeRecordings();
}

/** Send a voice note just kept; it waits instead, if another dictation has the phone. */
export async function sendKeptNote(
  meta: RecordingMeta<DictationTarget>,
  hooks: NoteHooks,
): Promise<boolean> {
  if (store.getState().session) return false;
  noteHooks.set(meta.id, hooks);
  await sendNote(takeUp(meta));
  return true;
}

/** Recordings being made right now outside a dictation (a voice note), which a launch or a finished dictation must not take up. */
const beingMade = new Set<string>();
export function holdRecording(id: string): () => void {
  beingMade.add(id);
  return () => void beingMade.delete(id);
}

let resuming = false;

/** A launch (or a finished dictation) takes up the oldest recording still waiting on this phone: read it, land its words, send if Send was pressed. */
export async function resumeRecordings(): Promise<void> {
  if (store.getState().session || resuming) return;
  resuming = true;
  try {
    // Not taken up: a recording still being made (a voice note held by its overlay), or one that could not be read
    // and waits in the unread list for a host, or for Retry or Discard.
    const [meta] = (await recordings.store.list(recordings.accountId())).filter(
      (m) => !beingMade.has(m.id) && !useUnreadReads.getState().reads[m.id],
    );
    // A dictation that began while the list was read has the microphone and its own recording.
    if (!meta || store.getState().session) return;
    if (meta.landed) {
      // Its words landed before the app went; only the audio is left.
      if (!(await removeAudio(meta.id))) return;
      resuming = false;
      await resumeRecordings();
      return;
    }
    const id = takeUp(meta);
    resuming = false;
    void readStored(id).catch((e: Error) => toast(errorCopy.title('recordingFailed'), e));
  } finally {
    resuming = false;
  }
}

/** Send what is in the box for `target`: the composer on screen sends its own draft. */
function submit(target: DictationTarget): void {
  const sink = wordSinkFor(target.key);
  if (sink?.submit) sink.submit();
  else if (target.draft) {
    toast(errorCopy.title('notSent'), 'The words are in the new-chat draft; open it to send');
  } else void sendLandedDraft(target.key);
}

export interface StartOptions {
  target: DictationTarget;
  /** The chat the host binds the live words to (a draft has none of its own). */
  chatId: string;
  engine: DictationEngine;
  tidy: boolean;
  editor: boolean;
  factory?: typeof startDictation;
}

function start(o: StartOptions): void {
  const waiting = store.getState().session;
  if (waiting && (waiting.reading || waiting.recording?.log === null)) {
    // A recording waiting to be read again (kept, or taken up at launch) is set aside, not thrown away: its audio
    // and its Send stay on the device, and it is taken up in order when this dictation ends.
    dropRow(waiting);
    store.setState({ session: null });
  } else cancel();
  const id = nextId++;
  const recordingId = randomUUID();
  const log = startRecordingLog(
    recordings.store,
    {
      id: recordingId,
      accountId: recordings.accountId(),
      startedAt: Date.now(),
      target: o.target,
      sendAfter: false,
      landed: false,
    },
    (e) => toast(errorCopy.title('recordingFailed'), e),
  );
  store.setState({
    session: {
      id,
      target: o.target,
      phase: 'listening',
      partial: '',
      notice: null,
      error: null,
      reading: null,
      startedAt: Date.now(),
      sendAfter: false,
      row: null,
      editor: o.editor,
      handle: null,
      recording: { id: recordingId, log },
    },
  });
  const handle = (o.factory ?? startDictation)(
    o.chatId,
    (partial) => hear(id, partial),
    (failure) => void settle(id, { kind: 'engine-error', failure }),
    // A preview or tidy-up failure is optional: logged, never shown, and the
    // recording carries on (spec/07 § Dictation into the composer).
    (message) => console.error(`[patch-voice] no live words: ${message}`),
    {
      engine: o.engine,
      tidy: o.tidy,
      onLiveLost: (notice) => patch(id, { notice }),
      onFrame: (pcm) => log.write(pcm),
    },
  );
  patch(id, { handle });
  // Too little room to keep it: refused, and said, as soon as the phone has answered.
  void roomToRecord().then(
    (room) => {
      if (room || store.getState().session?.id !== id) return;
      cancel();
      toast(errorCopy.title('noRoomToRecord'), 'Free some space on the phone and try again');
    },
    (e: Error) => toast(errorCopy.title('recordingFailed'), e),
  );
}

/** End the recording and keep its words. */
async function stop(): Promise<void> {
  const s = store.getState().session;
  if (!s || s.phase !== 'listening' || s.handle === null) return;
  patch(s.id, { phase: 'transcribing' });
  let ending: Ending;
  try {
    ending = await s.handle.finish(true);
  } catch (e) {
    ending = { kind: 'threw', error: e as Error };
  }
  await settle(s.id, ending);
}

/** Throw the dictation away; whatever it still has in flight lands nowhere. */
function cancel(): void {
  const s = store.getState().session;
  if (!s) return;
  dropRow(s);
  endWithoutWords(s);
  if (s.handle) void s.handle.finish(false);
  const rec = s.recording;
  if (rec)
    void Promise.resolve(rec.log?.end())
      .then(() => removeAudio(rec.id))
      .then((removed) => (removed ? resumeRecordings() : undefined));
}

/** Read a kept recording again. */
async function retry(): Promise<void> {
  const s = store.getState().session;
  if (s?.phase === 'error' && s.recording?.note) return sendNote(s.id);
  if (!s || s.phase !== 'error' || s.reading === null) return;
  const reading = s.reading;
  patch(s.id, { phase: 'transcribing', error: null });
  let text: string | Error;
  try {
    text = await transcribeReading(reading);
  } catch (e) {
    text = e as Error;
  }
  const live = current(s.id);
  if (!live) return;
  if (text instanceof Error) {
    await unread(live, text);
    await resumeRecordings();
  } else if (text.length === 0) await settle(s.id, { kind: 'no-speech' });
  else await settle(s.id, { kind: 'text', text });
}

/** Send was pressed mid-dictation, or while its recording waits to be read again: send once the words have landed. */
function requestSend(key?: string): void {
  const s = store.getState().session;
  if (!s) {
    // A recording that could not be read for this input: Send waits for its words, as it does for a live one.
    const held = Object.values(useUnreadReads.getState().reads).find((r) => r.target === key);
    if (held && held.row === undefined) held.sendWhenRead?.();
    return;
  }
  const row =
    s.row ?? (s.editor || s.target.draft ? null : showTranscribing(s.target.key, s.partial));
  patch(s.id, { sendAfter: true, row });
  if (s.recording) void keepFact(s.recording, { sendAfter: true });
  if (s.phase === 'listening') void stop();
  else if (s.phase === 'error') void retry();
}

/** A chat was created from new-chat draft `draftId`: its dictation now goes into that chat. */
function retarget(draftId: string, chatId: string, label: string): void {
  const s = store.getState().session;
  if (s?.target.draft && s.target.key === draftId) {
    const target = { key: chatId, draft: false, label };
    patch(s.id, { target });
    if (s.recording) void keepFact(s.recording, { target });
  }
}

/** A composer for `key` is on screen (mounted, focused, in the window); returns its going. */
function composerShown(key: string): () => void {
  const bump = (by: number) => (st: State) => {
    const n = (st.shown[key] ?? 0) + by;
    const { [key]: _gone, ...rest } = st.shown;
    return { shown: n > 0 ? { ...rest, [key]: n } : rest };
  };
  store.setState(bump(1));
  return () => store.setState(bump(-1));
}

/** The composer for `key` has gone for good, taking its dictation with it. */
function release(key: string): void {
  if (store.getState().session?.target.key === key) cancel();
}

export const dictationSession = {
  start,
  stop,
  cancel,
  retry,
  requestSend,
  retarget,
  composerShown,
  release,
};
