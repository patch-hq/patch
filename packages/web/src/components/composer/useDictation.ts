import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { joinWords, readFailure, stopWaiting, waitForHost } from '@patch/client';
import { errorCopy, liveWordsNotice, type VoiceFailure } from '@patch/wire';
import { readingOf, type Reading } from '@patch/wire/recording-pieces';
import { dictationSpeechSettings } from '@patch/wire/dictation-segmenter';
import { api } from '../../api/rest.js';
import { appendWords, keepInNewDraft, landWords } from '../../lib/composerDraftText.js';
import { deriveChatTitle } from '../../lib/chatTitle.js';
import {
  registerComposerMic,
  registerComposerReveal,
  registerLateWords,
} from '../../lib/composerMic.js';
import { startDictationMode, type DictationMode } from '../../lib/dictationMode.js';
import {
  startDictationPreview,
  type DictationPreview,
  type DictationPreviewCallbacks,
} from '../../lib/dictationPreview.js';
import { openFeatureSetup } from '../../lib/featureSetup.js';
import { startLocalDictationPreview } from '../../lib/localDictationPreview.js';
import { ownDictationEngine } from '../../lib/ownDictation.js';
import { wavBlobToPcm16 } from '../../lib/pcmWav.js';
import { sendLandedDraft } from '../../lib/dictatedSend.js';
import { roomToRecord } from '../../lib/recordingRoom.js';
import { holdRecording } from '../../lib/recordingLock.js';
import { resumeRecordings } from '../../lib/resumeRecordings.js';
import { recordings } from '../../lib/recordings.js';
import { transcribeReading } from '../../lib/transcribeReading.js';
import { smoothLevel } from '../../lib/smoothLevel.js';
import { useDictationReady } from '../../lib/useDictationReady.js';
import { TAP_THRESHOLD_MS, sendVoiceNote } from '../../lib/voiceController.js';
import {
  startRecording,
  type VoiceRecording,
  type VoiceRecorderDeps,
} from '../../lib/voiceRecorder.js';
import {
  useChatStore,
  requirePreferences,
  insertDictation,
  startRecordingLog,
  type RecordingLog,
} from '@patch/client';
import {
  useDictationSessionStore,
  followRetargets,
  type DictationTarget,
} from '../../stores/dictationSessionStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { useVoiceStore } from '../../stores/voiceStore.js';

/** Replaceable pieces, so tests can run dictation without a microphone or a network. */
/** A recording shorter than this (0.3 s at 16 kHz) is not worth reading. */
const TAIL_MIN_SAMPLES = 4800;

export interface DictationSeams {
  recorderFactory?(deps?: VoiceRecorderDeps): Promise<VoiceRecording>;
  transcribeClip?(clip: Blob): Promise<{ transcript: string }>;
  previewFactory?: typeof startDictationPreview;
  dictationModeFactory?: typeof startDictationMode;
}

export interface DictationOptions {
  chatId: string;
  newChatDraftId: string | undefined;
  hostId: string | null;
  /** The message editor: it dictates, but its words are never kept once it is closed. */
  isEdit: boolean;
  voiceDisabled: boolean;
  resolveChatId: (() => Promise<string | null>) | undefined;
  seams: DictationSeams;
  formRef: RefObject<HTMLFormElement | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  valueRef: RefObject<string>;
  setValue(update: string | ((cur: string) => string)): void;
  /** Puts `next` in the box and in its draft before returning; false when the draft does not hold it. */
  commitValue(next: string): boolean;
  /** Where the live words sit in the draft, null while none are showing. */
  cursorPosRef: RefObject<number | null>;
  pendingCursorRef: RefObject<number | null>;
  /** Sends `text`; false means it was not sent. */
  submit(text: string, dictated?: boolean): boolean;
}

/** Dictation into one composer: hold or tap the mic, or "Keep dictating". */
export function useDictation({
  chatId,
  newChatDraftId,
  hostId,
  isEdit,
  voiceDisabled,
  resolveChatId,
  seams: { recorderFactory, transcribeClip, previewFactory, dictationModeFactory },
  formRef,
  inputRef,
  valueRef,
  setValue,
  commitValue,
  cursorPosRef,
  pendingCursorRef,
  submit,
}: DictationOptions) {
  const pushError = useUiStore((s) => s.pushError);
  const { engine: computerDictationEngine, needsSetup: dictationNeedsSetup } = useDictationReady(
    hostId ?? undefined,
  );
  const noteActive = useVoiceStore((s) => s.note !== null);
  const noteStarting = useVoiceStore((s) => s.note?.starting === true);
  const [livePartial, setLivePartial] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const pressAt = useRef<number | null>(null);
  const toggledOpen = useRef(false);
  const [micState, setMicState] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>(
    'idle',
  );
  const recordingRef = useRef<VoiceRecording | null>(null);
  const previewRef = useRef<DictationPreview | null>(null);
  const lastPartialRef = useRef('');
  const sessionTokenRef = useRef<number | null>(null);
  const unfollowRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const inViewRef = useRef(true);
  const dictationKey = newChatDraftId ?? chatId;
  function publishBegin(): void {
    const name = useChatStore.getState().chats[chatId]?.name;
    const token = useDictationSessionStore.getState().begin(
      {
        kind: 'composer',
        id: chatId,
        label: name === undefined ? 'New chat' : deriveChatTitle(name),
        ...(newChatDraftId !== undefined ? { draftId: newChatDraftId } : {}),
      },
      {
        stop: () => {
          toggledOpen.current = false;
          void commitRecording();
        },
        cancel: cancelRecording,
      },
    );
    sessionTokenRef.current = token;
    // A chat made from the new-chat draft this is going into: the kept recording follows it.
    unfollowRef.current = followRetargets(token, (target) => logRef.current?.log.patch({ target }));
    if (!inViewRef.current) useDictationSessionStore.getState().setVisible(token, false);
  }
  function publishEnd(): void {
    const token = sessionTokenRef.current;
    sessionTokenRef.current = null;
    unfollowRef.current?.();
    unfollowRef.current = null;
    if (token !== null) useDictationSessionStore.getState().end(token);
  }
  function landWithoutComposer(words: string, send = false): void {
    const sayNewDraft = (why: string): void =>
      pushError(errorCopy.title('wordsInNewDraft'), {
        detail: `${why}: the words are in a new chat draft`,
      });
    if (isEdit) {
      keepInNewDraft(words);
      sayNewDraft('the message editor was closed');
      return;
    }
    const target = useDictationSessionStore.getState().session?.target ?? {
      id: chatId,
      draftId: newChatDraftId,
    };
    if (landWords(target, words).newDraft) sayNewDraft('the input is gone');
    else if (send) {
      // Send was pressed and the composer has gone: what landed goes as a held turn.
      if (target.draftId !== undefined)
        pushError(errorCopy.title('notSent'), {
          detail: 'The words are in the new-chat draft; open it to send',
        });
      else void sendLandedDraft(target.id);
    }
  }
  const recPrepareRef = useRef<Promise<void> | null>(null);
  const sendAfterDictationRef = useRef(false);
  const recGenRef = useRef(0);

  function stopPreview(): void {
    previewRef.current?.stop();
    previewRef.current = null;
  }
  /** A recording the live words did not cover, waiting for its words; null when nothing is kept. */
  const keptRef = useRef<Reading | null>(null);
  /** The recording on the device, kept as it is made; removed when its words have landed or it is discarded. */
  const logRef = useRef<{ id: string; log: RecordingLog<DictationTarget>; release(): void } | null>(
    null,
  );
  // Letting go of a recording's audio and of its lock; the next waiting recording is taken up when it is done.
  const releasingRef = useRef<Promise<void>>(Promise.resolve());
  function sayRecordingFailed(e: Error): void {
    pushError(errorCopy.title('recordingFailed'), { detail: e });
  }
  /**
   * The audio of the recording goes here and nowhere else (spec/07 § Nothing said is lost): its words have
   * landed (`landed`), the person threw it away, or it was read and held no speech, which is said.
   */
  function removeRecording(landed: boolean): void {
    const kept = logRef.current;
    logRef.current = null;
    if (!kept) return;
    releasingRef.current = kept.log
      .end()
      .then(() => (landed ? recordings.store.patch(kept.id, { landed: true }) : undefined))
      .then(() => recordings.store.remove(kept.id))
      .catch(sayRecordingFailed)
      .finally(kept.release);
  }
  /** The dictation is over but its audio is not: it is written out and its lock let go, for a page to take up. */
  function closeRecording(): void {
    const kept = logRef.current;
    logRef.current = null;
    if (!kept) return;
    releasingRef.current = kept.log.end().catch(sayRecordingFailed).finally(kept.release);
  }
  function settle(resume = true): void {
    closeRecording();
    keptRef.current = null;
    setNotice(null);
    setLivePartial('');
    setMicState('idle');
    publishEnd();
    // A recording that was waiting while this dictation had the microphone, or this one's own if it is still kept.
    if (resume)
      void releasingRef.current
        .then(() => resumeRecordings())
        .catch((e: Error) => sayRecordingFailed(e));
  }
  /** A new dictation is starting: this one's recording waits on the device, and an answer still on its way lands nowhere. */
  function asideRecording(): void {
    keptRef.current = null;
    sendAfterDictationRef.current = false;
    settle(false);
  }

  function startLivePreview(rec: VoiceRecording, gen: number, previewChatId: string): void {
    try {
      const engine = ownDictationEngine(requirePreferences());
      const callbacks: DictationPreviewCallbacks = {
        onPartial: (text: string) => {
          if (gen !== recGenRef.current) return;
          lastPartialRef.current = text;
          setLivePartial(text);
          if (sessionTokenRef.current !== null)
            useDictationSessionStore.getState().setPartial(sessionTokenRef.current, text);
        },
        // Live words are optional beside a recording (spec/07 § Dictation into
        // the composer): only a streaming engine, whose stream is the
        // transcript, says that it failed.
        onPreviewError: (message: string, failure?: VoiceFailure) => {
          console.error(`[patch-voice] no live words: ${message}`);
          if (streamingEngine(engine)) setNotice(liveWordsNotice(failure));
        },
        onPreviewBack: () => setNotice(null),
      };
      previewRef.current =
        previewFactory === undefined && engine === 'local'
          ? startLocalDictationPreview(previewChatId, callbacks)
          : (previewFactory ?? startDictationPreview)(
              previewChatId,
              callbacks,
              undefined,
              streamingEngine(engine),
            );
    } catch (e) {
      previewRef.current = null;
      const engine = ownDictationEngine(requirePreferences());
      if (streamingEngine(engine)) pushError(errorCopy.failed('dictation'), { detail: e as Error });
      else console.error(`[patch-voice] no live words: ${(e as Error).message}`);
    }
  }

  async function beginRecording(): Promise<void> {
    const gen = ++recGenRef.current;
    setMicState('starting');
    setLivePartial('');
    lastPartialRef.current = '';
    publishBegin();
    const factory = recorderFactory ?? startRecording;
    recPrepareRef.current = (async () => {
      let held: Promise<(() => void) | null> | undefined;
      let gave: (() => void) | undefined;
      try {
        const accountId = recordings.accountId();
        const id = crypto.randomUUID();
        // Other pages of this browser leave a recording alone while this one holds its lock.
        held = holdRecording(id);
        // The chat the live words go to may take a while (a new-chat draft makes one), or never
        // come with no connection: the recording does not wait for it.
        const previewChat = (resolveChatId ? resolveChatId() : Promise.resolve(chatId)).catch(
          () => null,
        );
        const [rec, release, room] = await Promise.all([
          factory().then((r) => {
            // The recorder resolves on the first audio frame: only now is it listening.
            if (gen === recGenRef.current) {
              setMicState('recording');
              if (sessionTokenRef.current !== null)
                useDictationSessionStore.getState().setPhase(sessionTokenRef.current, 'listening');
            }
            return r;
          }),
          held,
          roomToRecord(),
        ]);
        if (!release) throw new Error('another page holds this recording');
        gave = release;
        if (gen !== recGenRef.current) {
          rec.cancel();
          release();
          return;
        }
        if (!room) {
          rec.cancel();
          throw new Error('No space to record: free some space on this device and try again');
        }
        recordingRef.current = rec;
        const target = useDictationSessionStore.getState().session?.target;
        if (!target) throw new Error('the dictation has no target');
        const log = startRecordingLog(
          recordings.store,
          { id, accountId, startedAt: Date.now(), target, sendAfter: false, landed: false },
          (e) => pushError(errorCopy.title('recordingFailed'), { detail: e }),
        );
        logRef.current = { id, log, release };
        // Until the live words have a chat the audio waits here, up to a bound, so they start from the first word.
        let waiting: Int16Array[] | null = [];
        let waitingSamples = 0;
        rec.onPcm((pcm) => {
          log.write(pcm);
          if (waiting === null) {
            previewRef.current?.push(pcm);
            return;
          }
          waiting.push(pcm);
          waitingSamples += pcm.length;
          if (waitingSamples > WAIT_FOR_LIVE_CHAT_SAMPLES) giveUpLiveWords();
        });
        rec.onLevel(feedMicLevel);
        const giveUpLiveWords = (): void => {
          waiting = null;
          if (streamingEngine(ownDictationEngine(requirePreferences())))
            setNotice(liveWordsNotice(undefined));
        };
        void previewChat.then((previewChatId) => {
          const early = waiting;
          if (early === null) return;
          waiting = null;
          if (gen !== recGenRef.current || recordingRef.current !== rec) return;
          if (previewChatId === null) {
            giveUpLiveWords();
            return;
          }
          startLivePreview(rec, gen, previewChatId);
          for (const pcm of early) previewRef.current?.push(pcm);
        });
      } catch (e) {
        // The lock may still be on its way: it is let go as soon as it arrives.
        if (!gave) void held?.then((release) => release?.());
        else if (!logRef.current) gave();
        if (gen !== recGenRef.current) return;
        recordingRef.current = null;
        stopPreview();
        settle();
        pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
      }
    })();
    await recPrepareRef.current;
  }

  /** The words are in the box and its draft, or put somewhere they can still be found; throws when the draft does not hold them. */
  function place(transcript: string): void {
    const t = transcript.trim();
    if (t === '') pushError(errorCopy.title('nothingHeard'));
    if (!mountedRef.current) {
      const send = sendAfterDictationRef.current;
      sendAfterDictationRef.current = false;
      if (t) landWithoutComposer(t, send);
      return;
    }
    const saved = (next: string): void => {
      if (!commitValue(next)) throw new Error('the words could not be saved to the draft');
    };
    const cur = valueRef.current;
    const el = inputRef.current;
    const landed = insertDictation(
      cur,
      cursorPosRef.current ?? el?.selectionStart ?? cur.length,
      t,
    );
    const next = landed.text;
    const send = sendAfterDictationRef.current;
    sendAfterDictationRef.current = false;
    if (send) {
      if (!submit(next)) {
        saved(next);
        if (t) pushError(errorCopy.title('notSent'));
      }
    } else {
      if (t) {
        pendingCursorRef.current = landed.caret;
        saved(next);
      }
      inputRef.current?.focus();
    }
  }

  /** The words are placed first and only then is the audio let go: a kill in between puts them in twice, never none. */
  function land(transcript: string): void {
    place(transcript);
    removeRecording(true);
  }

  const landRef = useRef(land);
  landRef.current = land;

  /**
   * Read a recording through the transcribe route and land it, or keep it for Retry. The request
   * waits for the link by itself, so a recording read while offline lands when it comes back, once.
   */
  async function readAndLand(reading: Reading, prefix = ''): Promise<void> {
    keptRef.current = reading;
    const token = sessionTokenRef.current;
    const waitId = `composer:${token}`;
    stopWaiting(waitId);
    setMicState('transcribing');
    if (token !== null) {
      const st = useDictationSessionStore.getState();
      st.setPhase(token, 'transcribing');
      st.setControls(token, {
        stop: () => undefined,
        cancel: cancelRecording,
        aside: asideRecording,
      });
    }
    const keep = (said: string, waiting = false): void => {
      if (token === null) return;
      const st = useDictationSessionStore.getState();
      const what = sendAfterDictationRef.current ? 'Not sent' : 'Not read';
      st.setPhase(token, 'error', waiting ? said : `${what}: ${said}`);
      st.setControls(token, {
        stop: () => undefined,
        cancel: cancelRecording,
        aside: asideRecording,
        retry: () => void readAndLand(reading, prefix),
      });
    };
    let transcript: string;
    try {
      transcript = joinWords(prefix, await transcribeReading(reading, transcribeClip));
    } catch (e) {
      if (keptRef.current !== reading) return;
      // The one rule for a read that failed: a host that is away is waited for and read again when it returns,
      // anything else is said as a plain sentence, never the server's raw code.
      const failure = readFailure(e);
      if (failure.kind === 'waiting') {
        keep('Waiting for a host to read it', true);
        waitForHost(waitId, () => {
          if (keptRef.current === reading) void readAndLand(reading, prefix);
        });
      } else keep(failure.detail || failure.sentence);
      return;
    }
    if (keptRef.current !== reading) return;
    try {
      landRef.current(transcript);
    } catch (e) {
      keep((e as Error).message);
      return;
    }
    settle();
  }

  /** The recording is what was said: read what the device holds of it, from the clip when there is one, else from the storage. */
  async function readWhatWasRecorded(
    clip?: Blob,
    tail: { from: number; prefix: string } | null = null,
  ): Promise<void> {
    let pcm: Int16Array | null = null;
    try {
      if (clip) pcm = await wavBlobToPcm16(clip).catch(() => null);
      const kept = logRef.current;
      if (pcm === null) {
        if (!kept) throw new Error('there is no recording on the device to read');
        await kept.log.end();
        pcm = await recordings.store.read(kept.id);
      }
    } catch (e) {
      // The audio stays on the device; the next page to open, or the end of the next dictation, reads it.
      pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
      settle();
      return;
    }
    if (pcm.length === 0) {
      removeRecording(false);
      settle();
      pushError(errorCopy.title('nothingRecorded'), { detail: 'Hold a beat longer' });
      return;
    }
    // The live words settled the start of it: only the rest is read, and their words lead.
    if (tail !== null && pcm.length - tail.from >= TAIL_MIN_SAMPLES)
      await readAndLand(readingOf(pcm.subarray(tail.from)), tail.prefix);
    else if (tail !== null) {
      // Nothing worth reading is left after the settled words: they are the transcript.
      try {
        land(tail.prefix);
        settle();
        return;
      } catch (e) {
        console.error(`[patch-voice] reading the recording instead: ${(e as Error).message}`);
        await readAndLand(readingOf(pcm));
      }
    } else await readAndLand(readingOf(pcm));
  }

  async function commitRecording(): Promise<void> {
    const prep = recPrepareRef.current;
    if (prep) await prep.catch(() => undefined);
    const rec = recordingRef.current;
    recordingRef.current = null;
    recGenRef.current++; // invalidate any still-in-flight prepare
    const computerEngine = ownDictationEngine(requirePreferences());
    const streaming = streamingEngine(computerEngine);
    const livePreview = streaming ? previewRef.current : null;
    if (livePreview) previewRef.current = null;
    else stopPreview();
    if (!rec) {
      livePreview?.stop();
      settle();
      pushError(errorCopy.title('nothingRecorded'), { detail: 'Hold a beat longer' });
      return;
    }
    setMicState('transcribing');
    if (sessionTokenRef.current !== null)
      useDictationSessionStore.getState().setPhase(sessionTokenRef.current, 'transcribing');
    let clip: Blob | undefined;
    let words: string | null = null;
    let tail: { from: number; prefix: string } | null = null;
    try {
      clip = await rec.stop();
      if (streaming) {
        if (!livePreview) throw new Error('the live dictation never opened');
        words = await livePreview.finish();
      }
    } catch (e) {
      // Whatever failed, the recording is what was said: it is read instead.
      console.error(`[patch-voice] reading the recording instead: ${(e as Error).message}`);
    } finally {
      tail = livePreview?.tail?.() ?? null;
      livePreview?.stop();
    }
    if (words !== null) {
      try {
        land(words);
        settle();
        return;
      } catch (e) {
        console.error(`[patch-voice] reading the recording instead: ${(e as Error).message}`);
      }
    }
    await readWhatWasRecorded(clip, tail);
  }

  function cancelRecording(): void {
    removeRecording(false);
    sendAfterDictationRef.current = false;
    toggledOpen.current = false;
    recGenRef.current++;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    stopPreview();
    settle();
  }

  const [dictModeOn, setDictModeOn] = useState(false);
  const [dictModeStarting, setDictModeStarting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micLevelRef = useRef(0);
  function feedMicLevel(raw: number): void {
    micLevelRef.current = smoothLevel(micLevelRef.current, raw);
    setMicLevel(micLevelRef.current);
  }
  const [dictPending, setDictPending] = useState(0);
  const dictModeRef = useRef<DictationMode | null>(null);
  function stopDictationMode(discard = false): void {
    const mode = dictModeRef.current;
    dictModeRef.current = null;
    if (discard) mode?.cancel();
    else mode?.stop();
    setLivePartial('');
    setDictModeOn(false);
    setDictModeStarting(false);
    if (discard) setDictPending(0);
  }
  function startDictMode(): void {
    if (voiceDisabled || noteActive || micState !== 'idle') return;
    if (dictationNeedsSetup) {
      openFeatureSetup('dictation', { hostId: hostId ?? undefined });
      return;
    }
    if (dictModeRef.current) {
      stopDictationMode();
      return;
    }
    if (computerDictationEngine === 'local') {
      pushError(errorCopy.title('keepDictatingOff'), {
        detail: 'Not available with Parakeet. Pick another engine in Settings → Dictation.',
      });
      return;
    }
    const factory = dictationModeFactory ?? startDictationMode;
    const prefs = requirePreferences();
    const mode = factory(
      {
        transcribe: (c: Blob) => api.voiceTranscribe({ name: 'voice.wav', source: c }),
        ...(prefs.dictationTurnDetection
          ? { turnCheck: (c: Blob) => api.voiceTurnCheck({ name: 'turn.wav', source: c }) }
          : {}),
        segmenter: dictationSpeechSettings(prefs),
        openPreview: (pcb: DictationPreviewCallbacks) =>
          (previewFactory ?? startDictationPreview)(chatId, pcb),
      },
      {
        onPartial: (t: string) => setLivePartial(t),
        onText: (t: string) => {
          const text = appendWords(valueRef.current, t);
          if (!submit(text, true)) {
            setValue(text);
            pushError(errorCopy.title('notSent'));
          }
        },
        onBusy: (n: number) => setDictPending(n),
        onLevel: feedMicLevel,
        onError: (message: string) => pushError(errorCopy.failed('dictation'), { detail: message }),
      },
    );
    dictModeRef.current = mode;
    setDictModeOn(true);
    setDictModeStarting(true);
    void mode.ready.then(
      () => {
        if (dictModeRef.current === mode) setDictModeStarting(false);
      },
      () => undefined,
    );
    mode.ready.catch((e: Error) => {
      if (dictModeRef.current !== mode) return;
      dictModeRef.current = null;
      setDictModeOn(false);
      setDictModeStarting(false);
      pushError(errorCopy.title('recordingFailed'), { detail: e });
    });
  }
  useEffect(() => () => stopDictationMode(true), [chatId]);

  /** The mic is open for dictation. */
  const capturing = micState === 'recording' || micState === 'starting' || dictModeOn;

  function onMicDown(at: number): void {
    if (dictModeRef.current) {
      stopDictationMode();
      return;
    }
    if (dictationNeedsSetup) {
      openFeatureSetup('dictation', { hostId: hostId ?? undefined });
      return;
    }
    if (noteActive) {
      toggledOpen.current = false;
      sendVoiceNote();
      return;
    }
    if (toggledOpen.current) {
      toggledOpen.current = false;
      void commitRecording();
      return;
    }
    // A recording waiting to be read is set aside, not refused: its audio stays on the device and it is taken up
    // in order when this dictation ends.
    if (keptRef.current) asideRecording();
    const other = useDictationSessionStore.getState().session;
    if (other && other.token !== sessionTokenRef.current) {
      if (other.phase === 'listening' || other.phase === 'starting') {
        other.controls.stop();
        return;
      }
      other.controls.aside?.();
    }
    pressAt.current = at;
    void beginRecording();
  }
  function onMicUp(at: number): void {
    if (pressAt.current === null) return;
    const held = at - pressAt.current;
    pressAt.current = null;
    if (held < TAP_THRESHOLD_MS) {
      toggledOpen.current = true;
      return;
    }
    void commitRecording();
  }

  const micHandlersRef = useRef({ down: onMicDown, up: onMicUp });
  micHandlersRef.current = { down: onMicDown, up: onMicUp };
  useEffect(() => {
    if (isEdit) return;
    return registerComposerMic(chatId, {
      down: (at) => micHandlersRef.current.down(at),
      up: (at) => micHandlersRef.current.up(at),
    });
  }, [chatId, isEdit]);

  useEffect(() => {
    if (isEdit) return;
    return registerLateWords(dictationKey, (words) =>
      commitValue(appendWords(valueRef.current, words)),
    );
  }, [dictationKey, isEdit]);
  useEffect(() => {
    if (isEdit) return;
    const form = formRef.current;
    if (!form) return;
    const key = dictationKey;
    const report = (visible: boolean): void => {
      inViewRef.current = visible;
      useDictationSessionStore.getState().setTargetVisible('composer', key, visible);
    };
    const io = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) report(last.isIntersecting);
    });
    io.observe(form);
    const unreveal = registerComposerReveal(key, () => {
      form.scrollIntoView({ block: 'nearest' });
      inputRef.current?.focus();
    });
    return () => {
      io.disconnect();
      unreveal();
      inViewRef.current = true;
      useDictationSessionStore.getState().setTargetVisible('composer', key, false);
    };
  }, [dictationKey, isEdit]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recordingRef.current === null) {
        previewRef.current?.stop();
        previewRef.current = null;
      }
    };
  }, []);

  function requestSend(): void {
    sendAfterDictationRef.current = true;
    // Kept with the recording, so a kill or a set-aside still sends it once its words have landed.
    logRef.current?.log.patch({ sendAfter: true });
    if (keptRef.current && useDictationSessionStore.getState().session?.phase === 'error') {
      void readAndLand(keptRef.current);
      return;
    }
    if (micState === 'recording' || micState === 'starting') {
      toggledOpen.current = false;
      pressAt.current = null;
      void commitRecording();
    }
  }

  function escape(): boolean {
    if (dictModeRef.current) {
      stopDictationMode(true);
      return true;
    }
    if (micState === 'idle') return false;
    cancelRecording();
    return true;
  }

  return {
    micState,
    capturing,
    notice: micState === 'recording' ? notice : null,
    livePartial,
    level: micLevel,
    modeOn: dictModeOn,
    modeStarting: dictModeStarting,
    noteStarting,
    modePending: dictPending,
    noteActive,
    dictationNeedsSetup,
    onMicDown,
    onMicUp,
    holding: () => pressAt.current !== null,
    cancel: cancelRecording,
    requestSend,
    escape,
    keepDictating: startDictMode,
  };
}

/** The engines whose live stream is the transcript (spec/07 § Dictation engines). */
/** How much audio waits for the live words' chat (30 s at 16 kHz) before they are given up, so memory stays bounded. */
const WAIT_FOR_LIVE_CHAT_SAMPLES = 16_000 * 30;

function streamingEngine(engine: string): boolean {
  return (
    engine === 'deepgram' || engine === 'elevenlabs' || engine === 'host' || engine === 'local'
  );
}
