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
import { createDeviceStore, startRecordingLog, type RecordingLog } from '@patch/client';
import { errorCopy, voiceFailureOf, type SurfaceFailure } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';
import { pushVoiceError } from './voiceErrors';
import { clearTranscribing, sendLandedDraft, showTranscribing } from './dictatedSend';
import {
  startDictation,
  transcribeReading,
  type DictationEngine,
  type DictationHandle,
  type DictationOutcome,
} from './dictation';
import { readingOf, type Reading } from '@patch/wire/recording-pieces';
import { MIN_UTTERANCE_MS, SAMPLE_RATE } from './dictationCapture';
import { recordings } from './recordings';
import { landDictatedWords, wordSinkFor, type WordPlace } from './dictationWords';

export interface DictationTarget {
  /** The composer's draft key: a chat's id, or the new-chat draft's id. */
  key: string;
  /** The words are going into an unsent new-chat draft, not a chat. */
  draft: boolean;
  /** What the words are going into, for the pill: the chat's name. */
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
  recording: { id: string; log: RecordingLog<DictationTarget> | null } | null;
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

function dropRow(s: DictationSession): void {
  if (s.row !== null) clearTranscribing(s.target.key, s.row);
}

/** Put a recording that could not be read to one side, for Try again or Clear. A Send pressed stays pressed. */
function keep(s: DictationSession, reading: Reading, error: string): void {
  patch(s.id, { phase: 'error', reading, error, handle: null });
}

/** The one way a dictation ends. Says why when there are no words; never a silent no-op. */
async function settle(id: number, ending: Ending): Promise<void> {
  const s = current(id);
  if (!s) return;
  let land: { words: string; where: WordPlace } | null = null;
  // A no-text outcome still sends what was typed: Send was pressed.
  let sends = false;
  switch (ending.kind) {
    case 'text':
      land = { words: ending.text, where: 'caret' };
      sends = true;
      break;
    case 'no-audio':
      toast(errorCopy.title('nothingRecorded'), 'The mic never started');
      sends = true;
      break;
    case 'too-short':
      toast(errorCopy.title('tooShort'), `${(ending.ms / 1000).toFixed(1)}s`);
      sends = true;
      break;
    case 'no-speech':
      toast(errorCopy.title('nothingHeard'));
      sends = true;
      break;
    case 'failed':
      toast(errorCopy.failed('transcription'), `${ending.reason} — recording kept`);
      keep(s, ending.reading, ending.reason);
      return;
    case 'partial':
      // The recogniser died at the end: keep what it heard, editable, and never
      // auto-send a possibly truncated message.
      land = { words: ending.text, where: 'end' };
      toastFailure(errorCopy.failed('dictation'), ending.reason);
      break;
    case 'engine-error': {
      const heard = s.partial.trim();
      if (heard.length > 0) land = { words: heard, where: 'end' };
      toastFailure(
        errorCopy.failed('dictation'),
        typeof ending.failure === 'string' && heard.length > 0
          ? `${ending.failure} — kept what was heard`
          : ending.failure,
      );
      break;
    }
    case 'threw': {
      const coded = voiceFailureOf(ending.error);
      if (coded) pushVoiceError(coded);
      else toast(errorCopy.failed('transcription'), ending.error);
      break;
    }
    case 'discarded':
      break;
  }
  dropRow(s);
  store.setState({ session: null });
  const rec = s.recording;
  if (rec) {
    try {
      await rec.log?.end();
      if (land) await keepFact(rec, { landed: true });
    } catch (e) {
      toast(errorCopy.title('recordingFailed'), e as Error);
    }
  }
  try {
    if (land) landDictatedWords(s.target.key, s.target.draft, land.words, land.where);
  } catch (e) {
    toast(errorCopy.failed('dictation'), e as Error);
    return;
  }
  if (rec) void confirm(rec.id);
  if (sends && s.sendAfter) submit(s.target);
}

/** Change a fact of the kept recording, in order with its writes while it is still being made. */
async function keepFact(
  rec: NonNullable<DictationSession['recording']>,
  change: Parameters<RecordingLog<DictationTarget>['patch']>[0],
): Promise<void> {
  if (rec.log) rec.log.patch(change);
  else await recordings.store.patch(rec.id, change);
}

/** The words are where they go, or there are none to keep: the audio is let go, and the next waiting recording is taken up. */
async function confirm(recordingId: string): Promise<void> {
  try {
    await recordings.store.remove(recordingId);
    await resumeRecordings();
  } catch (e) {
    toast(errorCopy.title('recordingFailed'), e as Error);
  }
}

/** A launch (or a finished dictation) takes up the oldest recording still waiting on this phone: read it, land its words, send if Send was pressed. */
export async function resumeRecordings(): Promise<void> {
  if (store.getState().session) return;
  const [meta] = await recordings.store.list(recordings.accountId());
  if (!meta) return;
  const pcm = meta.landed ? new Int16Array(0) : await recordings.store.read(meta.id);
  if (meta.landed || pcm.length < (MIN_UTTERANCE_MS / 1000) * SAMPLE_RATE) {
    await confirm(meta.id);
    return;
  }
  store.setState({
    session: {
      id: nextId++,
      target: meta.target,
      phase: 'error',
      partial: '',
      notice: null,
      error: null,
      reading: readingOf(pcm),
      startedAt: meta.startedAt,
      sendAfter: meta.sendAfter,
      row: meta.sendAfter && !meta.target.draft ? showTranscribing(meta.target.key) : null,
      editor: false,
      handle: null,
      recording: { id: meta.id, log: null },
    },
  });
  void retry();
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
  if (store.getState().session?.reading) {
    toast(errorCopy.title('dictationBusy'), 'The last recording is still waiting to be read');
    return;
  }
  cancel();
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
    (partial) => patch(id, { partial }),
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
  store.setState({ session: null });
  if (s.handle) void s.handle.finish(false);
  const rec = s.recording;
  if (rec) void Promise.resolve(rec.log?.end()).then(() => confirm(rec.id));
}

/** Read a kept recording again. */
async function retry(): Promise<void> {
  const s = store.getState().session;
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
    toast(errorCopy.failed('transcription'), `${text.message} — recording kept`);
    keep(live, reading, text.message);
  } else if (text.length === 0) {
    toast(errorCopy.title('nothingHeard'), 'Recording kept');
    keep(live, reading, 'no speech recognised');
  } else await settle(s.id, { kind: 'text', text });
}

/** Send was pressed mid-dictation, or while its recording waits to be read again: send once the words have landed. */
function requestSend(): void {
  const s = store.getState().session;
  if (!s) return;
  const row = s.row ?? (s.editor || s.target.draft ? null : showTranscribing(s.target.key));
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
