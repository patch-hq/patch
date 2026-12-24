import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { LIVE_WORDS_STOPPED, errorCopy } from '@patch/wire';
import { readingOf, type Reading } from '@patch/wire/recording-pieces';
import { dictationSpeechSettings } from '@patch/wire/dictation-segmenter';
import { api } from '../../api/rest.js';
import { appendWords, appendToDraft, keepInNewDraft } from '../../lib/composerDraftText.js';
import { deriveChatTitle } from '../../lib/chatTitle.js';
import {
  landLateWords,
  registerComposerMic,
  registerComposerReveal,
  registerLateWords,
} from '../../lib/composerMic.js';
import { startDictationMode, type DictationMode } from '../../lib/dictationMode.js';
import {
  startDictationPreview,
  type DictationPreview,
  type DictationPreviewCallbacks,
  PreviewRefused,
} from '../../lib/dictationPreview.js';
import { openFeatureSetup } from '../../lib/featureSetup.js';
import { startLocalDictationPreview } from '../../lib/localDictationPreview.js';
import { ownDictationEngine } from '../../lib/ownDictation.js';
import { wavBlobToPcm16 } from '../../lib/pcmWav.js';
import { holdRecording } from '../../lib/recordingLock.js';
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
  function landWithoutComposer(words: string): void {
    markLanded();
    const target = useDictationSessionStore.getState().session?.target;
    const lost = (why: string): void => {
      keepInNewDraft(words);
      pushError(errorCopy.title('wordsInNewDraft'), {
        detail: `${why}: the words are in a new chat draft`,
      });
    };
    if (isEdit) {
      lost('the message editor was closed');
      return;
    }
    if (target && target.draftId === undefined && target.id !== chatId) {
      const created = target.id;
      landLateWords(created, words, () => void appendToDraft({ chatId: created }, words));
      return;
    }
    landLateWords(dictationKey, words, () => {
      if (!appendToDraft({ chatId, newChatDraftId }, words)) lost('the new-chat draft is gone');
    });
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
  function markLanded(): void {
    logRef.current?.log.patch({ landed: true });
  }
  function dropRecording(): void {
    const kept = logRef.current;
    logRef.current = null;
    if (!kept) return;
    void kept.log
      .end()
      .then(() => recordings.store.remove(kept.id))
      .catch((e: Error) => pushError(errorCopy.title('recordingFailed'), { detail: e }))
      .finally(kept.release);
  }
  function settle(): void {
    dropRecording();
    keptRef.current = null;
    setNotice(null);
    setLivePartial('');
    setMicState('idle');
    publishEnd();
  }

  function startLivePreview(rec: VoiceRecording, gen: number, previewChatId: string): void {
    try {
      const engine = ownDictationEngine(requirePreferences());
      const openPreview =
        previewFactory ?? (engine === 'local' ? startLocalDictationPreview : startDictationPreview);
      previewRef.current = openPreview(previewChatId, {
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
        onPreviewError: (message: string, refused?: boolean) => {
          console.error(`[patch-voice] no live words: ${message}`);
          if (!streamingEngine(engine)) return;
          if (refused) pushError(errorCopy.failed('dictation'), { detail: message });
          else setNotice(LIVE_WORDS_STOPPED);
        },
      });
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
        const [rec, previewChatId, release] = await Promise.all([
          factory().then((r) => {
            // The recorder resolves on the first audio frame: only now is it listening.
            if (gen === recGenRef.current) {
              setMicState('recording');
              if (sessionTokenRef.current !== null)
                useDictationSessionStore.getState().setPhase(sessionTokenRef.current, 'listening');
            }
            return r;
          }),
          resolveChatId ? resolveChatId() : Promise.resolve(chatId),
          held,
        ]);
        if (!release) throw new Error('another page holds this recording');
        gave = release;
        if (gen !== recGenRef.current) {
          rec.cancel();
          release();
          return;
        }
        if (previewChatId === null) {
          rec.cancel();
          release();
          settle();
          return;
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
        rec.onPcm((pcm) => {
          log.write(pcm);
          previewRef.current?.push(pcm);
        });
        rec.onLevel(feedMicLevel);
        startLivePreview(rec, gen, previewChatId);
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

  function land(transcript: string): void {
    markLanded();
    const t = transcript.trim();
    if (!mountedRef.current) {
      sendAfterDictationRef.current = false;
      if (t) landWithoutComposer(t);
      else pushError(errorCopy.title('nothingHeard'));
      return;
    }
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
        setValue(next);
        pushError(t ? errorCopy.title('notSent') : errorCopy.title('nothingHeard'));
      }
    } else {
      if (t) {
        pendingCursorRef.current = landed.caret;
        setValue(next);
      }
      inputRef.current?.focus();
    }
  }

  const landRef = useRef(land);
  landRef.current = land;

  /**
   * Read a recording through the transcribe route and land it, or keep it for Retry. The request
   * waits for the link by itself, so a recording read while offline lands when it comes back, once.
   */
  async function readAndLand(reading: Reading): Promise<void> {
    keptRef.current = reading;
    const token = sessionTokenRef.current;
    setMicState('transcribing');
    if (token !== null) {
      const st = useDictationSessionStore.getState();
      st.setPhase(token, 'transcribing');
      st.setControls(token, { stop: () => undefined, cancel: cancelRecording });
    }
    let transcript: string;
    try {
      transcript = await transcribeReading(reading, transcribeClip);
    } catch (e) {
      if (keptRef.current !== reading) return;
      if (token !== null) {
        const st = useDictationSessionStore.getState();
        const what = sendAfterDictationRef.current ? 'Not sent' : 'Not read';
        st.setPhase(token, 'error', `${what}: ${(e as Error).message}`);
        st.setControls(token, {
          stop: () => undefined,
          cancel: cancelRecording,
          retry: () => void readAndLand(reading),
        });
      }
      return;
    }
    if (keptRef.current !== reading) return;
    landRef.current(transcript);
    settle();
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
    let handedOver = false;
    try {
      const clip = await rec.stop();
      let transcript: string;
      if (streaming) {
        if (!livePreview) throw new Error('the live dictation never opened');
        try {
          transcript = await livePreview.finish();
        } catch (e) {
          if (e instanceof PreviewRefused) throw e;
          const reading = readingOf(await wavBlobToPcm16(clip));
          handedOver = true;
          await readAndLand(reading);
          return;
        } finally {
          livePreview.stop();
        }
      } else {
        // The engine reads the whole clip once it is over; a read that fails is kept like any other.
        const reading = readingOf(await wavBlobToPcm16(clip));
        handedOver = true;
        await readAndLand(reading);
        return;
      }
      land(transcript);
    } catch (e) {
      sendAfterDictationRef.current = false;
      const heard = lastPartialRef.current.trim();
      if (heard && !mountedRef.current) landWithoutComposer(heard);
      else if (heard) {
        setValue(appendWords(valueRef.current, heard));
        inputRef.current?.focus();
      }
      pushError(errorCopy.failed('transcription'), { detail: e as Error });
    } finally {
      lastPartialRef.current = '';
      if (!handedOver) settle();
    }
  }

  function cancelRecording(): void {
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

  /** The mic is open for dictation: it can be stopped with no connection, though not started. */
  const capturing = micState === 'recording' || micState === 'starting' || dictModeOn;

  function onMicDown(at: number): void {
    if (dictModeRef.current) {
      stopDictationMode();
      return;
    }
    if (voiceDisabled && !capturing) return;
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
    if (keptRef.current) {
      pushError(errorCopy.title('dictationBusy'), {
        detail: 'The last recording is still waiting to be read',
      });
      return;
    }
    const other = useDictationSessionStore.getState().session;
    if (other && other.token !== sessionTokenRef.current) {
      if (other.phase === 'listening' || other.phase === 'starting') other.controls.stop();
      else
        pushError(errorCopy.title('dictationBusy'), {
          detail: 'The last dictation is still being read',
        });
      return;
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
    return registerLateWords(dictationKey, (words) => {
      setValue((cur) => appendWords(cur, words));
    });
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
function streamingEngine(engine: string): boolean {
  return (
    engine === 'deepgram' || engine === 'elevenlabs' || engine === 'host' || engine === 'local'
  );
}
