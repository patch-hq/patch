import React from 'react';
import { Dimensions, Keyboard, type TextInputInstance, type ViewInstance } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { errorCopy } from '@patch/wire';
import { dictationSpeechSettings } from '@patch/wire/dictation-segmenter';
import { dictationEngineFor } from '../../lib/dictationEngine';
import { insertDictation } from '../../lib/dictationInsert';
import { startDictationMode, type DictationModeHandle } from '../../lib/dictationMode';
import {
  appendWords,
  landDictatedWords,
  registerReveal,
  registerWordSink,
} from '../../lib/dictationWords';
import {
  startDictation,
  transcribeClip,
  warmDictation,
  type DictationHandle,
} from '../../lib/dictation';
import { joinQuotes, splitQuotes } from '../../lib/composerQuotes';
import { clearTranscribing, sendLandedDraft, showTranscribing } from '../../lib/dictatedSend';
import { ensureDictationReady } from '../../lib/voiceReadiness';
import { useDictationSessionStore } from '../../stores/dictationSessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUiStore } from '../../stores/uiStore';
import type { ComposerDraft } from './useComposerDraft';
import type { SendFlags } from './useSendPipeline';

export type MicState = 'idle' | 'recording' | 'transcribing';

/**
 * Dictation into this composer (spec/07 § Dictation into the composer): the
 * mic fills the draft, editable, and never sends by itself. Mode (long-press
 * → Keep dictating) sends each finished utterance as its own message.
 *
 * Tap toggles, hold talks. The hold commits on the raw touch end, never
 * `onPressOut`: React Native fires that on leaving the press rect too, so a few
 * px of finger drift would commit the clip mid-word. The recording is
 * published as a session (stores/dictationSessionStore) so the pill carries it
 * on after this composer has gone, and its words land in the draft they were
 * dictated into. Every no-text outcome names its cause; none is a silent no-op.
 */
export function useDictation({
  chatId,
  dictationChatId,
  isNewChatDraft,
  editing,
  d,
  inputRef,
  label,
  submitRef,
  dictationFactory,
  dictationModeFactory,
}: {
  chatId: string;
  dictationChatId: string | null | undefined;
  isNewChatDraft: boolean;
  editing: boolean;
  d: ComposerDraft;
  inputRef: React.RefObject<TextInputInstance | null>;
  /** The chat's title, shown on the session pill. */
  label: string;
  /** Sends the draft. The ref is read after awaits, so it always sees the latest render. */
  submitRef: React.RefObject<(flags?: SendFlags) => void>;
  dictationFactory?: typeof startDictation;
  dictationModeFactory?: typeof startDictationMode;
}) {
  const [micState, setMicState] = React.useState<MicState>('idle');
  // The interim transcript, shown inside the input while recording.
  const [livePartial, setLivePartial] = React.useState('');
  // Readable from callbacks that outlive a render: a failed dictation keeps these words.
  const livePartialRef = React.useRef('');
  livePartialRef.current = livePartial;
  const sendAfterDictationRef = React.useRef(false);
  // The transcript row standing in for a turn sent mid-dictation, until its words land.
  const transcribingRowRef = React.useRef<string | null>(null);
  function clearSendAfter(): void {
    sendAfterDictationRef.current = false;
    const row = transcribingRowRef.current;
    transcribingRowRef.current = null;
    if (row !== null) clearTranscribing(chatId, row);
  }
  const dictationRef = React.useRef<DictationHandle | null>(null);
  const [failedClip, setFailedClip] = React.useState<string | null>(null);
  // Set when Clear is pressed, so a partial or result already in flight is dropped.
  const discardedRef = React.useRef(false);
  // Bumped when a dictation begins and when one is cleared: a commit still in
  // flight can tell it belongs to a session that is no longer current.
  const dictationEpochRef = React.useRef(0);
  // Resolve mic permission + the recording audio mode BEFORE the user ever
  // presses, so `startDictation` has nothing to await before the microphone
  // opens (lib/dictation.ts § TIMING). Rejections are not surfaced from here:
  // this is speculative work on a screen the user may never dictate from, and
  // the authoritative permission failure is reported by the press path.
  React.useEffect(() => {
    void warmDictation().catch(() => undefined);
  }, []);
  // The dictation session this composer's recording is published as
  // (stores/dictationSessionStore): the pill shows it, and its controls reach
  // this recording after the composer has gone. Leaving the chat does not end a
  // dictation — it carries on and its words land in the draft it started in
  // (spec/07 § Dictation into the composer — When the input is off screen).
  const sessionTokenRef = React.useRef<number | null>(null);
  // A dictation into this chat started by an earlier composer that has since
  // gone (the chat was left mid-dictation and opened again). This composer
  // takes it over: the live words show in this input, the pill goes, and this
  // input's controls finish or discard that recording, whose words then land
  // here (spec/15 § Composer).
  const adopted = useDictationSessionStore((st) =>
    !editing &&
    st.session !== null &&
    st.session.target.key === chatId &&
    st.session.target.draft === isNewChatDraft &&
    st.session.token !== sessionTokenRef.current
      ? st.session
      : null,
  );
  const sendAfterAdoptedRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const screenFocusedRef = React.useRef(true);
  const inWindowRef = React.useRef(true);
  const rootRef = React.useRef<ViewInstance>(null);
  function publishVisibility(): void {
    const visible = mountedRef.current && screenFocusedRef.current && inWindowRef.current;
    const token = sessionTokenRef.current;
    if (token !== null) {
      useDictationSessionStore.getState().setVisible(token, visible);
      return;
    }
    // A dictation into this chat that an earlier composer started (the chat was
    // left and opened again): this input is where its words are going, so it
    // stands in for the pill while it shows.
    if (!editing) useDictationSessionStore.getState().setTargetVisible(chatId, visible);
  }
  // Whether the composer is inside the window (not scrolled out of sight).
  function checkInWindow(): void {
    rootRef.current?.measureInWindow((x, y, w, h) => {
      const win = Dimensions.get('window');
      inWindowRef.current = y + h > 0 && y < win.height && x + w > 0 && x < win.width;
      publishVisibility();
    });
  }
  function publishBegin(): void {
    sessionTokenRef.current = useDictationSessionStore.getState().begin(
      {
        key: chatId,
        draft: isNewChatDraft,
        label: label,
      },
      {
        stop: () => void commitDictation(),
        cancel: cancelDictation,
      },
    );
    publishVisibility();
    checkInWindow();
  }
  function publishEnd(): void {
    const token = sessionTokenRef.current;
    sessionTokenRef.current = null;
    if (token !== null) useDictationSessionStore.getState().end(token);
  }
  /** Where the running dictation's words belong: the session's target, which a created chat may have taken over. */
  function dictationTarget(): { key: string; draft: boolean } {
    const t = useDictationSessionStore.getState().session?.target;
    return t ? { key: t.key, draft: t.draft } : { key: chatId, draft: isNewChatDraft };
  }
  /** Append `words` to the draft and put the caret after them, as typing would. */
  function appendAtEnd(cur: string, words: string): string {
    const next = appendWords(cur, words);
    d.placeCaret(splitQuotes(next).body.length);
    return next;
  }
  /**
   * Land dictated words. On screen they go in at the caret (or at the end);
   * after the composer has gone — or when the dictation was retargeted to a
   * chat created from the new-chat screen — into the draft they belong to.
   */
  function landWords(words: string, where: 'caret' | 'end' = 'caret'): void {
    const target = dictationTarget();
    if (mountedRef.current && !editing && target.key === chatId) {
      if (where === 'end') {
        d.updateDraft((cur) => appendAtEnd(cur, words));
        return;
      }
      d.updateDraft((cur) => {
        const split = splitQuotes(cur);
        const landed = insertDictation(split.body, d.cursorPos, words);
        d.placeCaret(landed.caret);
        return joinQuotes(split.quotes, landed.text);
      });
      return;
    }
    landDictatedWords(target.key, target.draft, words);
  }
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!editing) {
        // The dictation outlives this composer — its own, or one it took over:
        // the pill takes over.
        publishVisibility();
        return;
      }
      // An editor's words have nowhere to go once it is gone; release the mic.
      const handle = dictationRef.current;
      dictationRef.current = null;
      if (handle) void handle.finish(false);
      publishEnd();
    };
  }, []);
  // Words that land while this composer is on screen for the key go in front
  // of the user, after whatever they have typed since.
  React.useEffect(() => {
    if (editing) return;
    return registerWordSink(chatId, (words) => {
      d.updateDraft((cur) => appendAtEnd(cur, words));
      if (sendAfterAdoptedRef.current) {
        sendAfterAdoptedRef.current = false;
        submitRef.current();
      }
    });
  }, [chatId, editing]);
  // The screen this composer is on can be covered by another (a stack screen
  // stays mounted underneath): the pill stands in for it. Tapping the pill
  // brings a showing-but-scrolled-away composer back, or navigates to one that
  // is covered.
  useFocusEffect(
    React.useCallback(() => {
      screenFocusedRef.current = true;
      publishVisibility();
      checkInWindow();
      const unreveal = editing
        ? () => undefined
        : registerReveal(chatId, () => inputRef.current?.focus());
      return () => {
        screenFocusedRef.current = false;
        publishVisibility();
        unreveal();
      };
    }, [chatId, editing]),
  );
  function beginDictation(): void {
    // spec/07 § Dictation engines: the engine is an account setting. It is
    // loaded at launch; a press that beats it waits for it.
    const settings = useSettingsStore.getState().data;
    if (settings === null) {
      void useSettingsStore
        .getState()
        .load()
        .then(() => {
          if (useSettingsStore.getState().data === null) {
            const why = useSettingsStore.getState().error ?? 'unknown error';
            useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: why });
            return;
          }
          beginDictation();
        });
      return;
    }
    let picked: ReturnType<typeof dictationEngineFor>;
    try {
      picked = dictationEngineFor(settings.preferences.voiceConfig.dictation, {
        surfaceId: settings.devices.find((d) => d.isCurrent)?.surfaceId,
        deviceDictation: settings.preferences.deviceDictation,
      });
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: e as Error });
      return;
    }
    const { engine, tidy } = picked;
    // Dictation on a backend this chat's host has no key for is refused at the
    // press, not after the user has spoken (the host refuses it too). The
    // phone's recogniser needs no key.
    if (engine !== 'phone' && !ensureDictationReady(chatId)) return;
    discardedRef.current = false;
    keptClipRef.current = false;
    dictationEpochRef.current += 1;
    // Dictating is talking, not typing: put the keyboard away so the listening
    // strip and the live words have the room (spec/07 § Dictation into the
    // composer). The input is not locked — tapping it brings the keyboard back.
    Keyboard.dismiss();
    inputRef.current?.blur();
    setLivePartial('');
    setMicState('recording');
    if (!editing) publishBegin();
    const factory = dictationFactory ?? startDictation;
    dictationRef.current = factory(
      dictationChatId ?? chatId,
      (text: string): void => {
        if (discardedRef.current) return;
        livePartialRef.current = text;
        setLivePartial(text);
        const token = sessionTokenRef.current;
        if (token !== null) {
          useDictationSessionStore.getState().setPartial(token, text);
          checkInWindow();
        }
      },
      (message: string): void => {
        if (discardedRef.current) return;
        dictationRef.current = null;
        // Words already shown are never discarded: they land in the draft they
        // were dictated into, even if the composer has gone.
        const heard = livePartialRef.current.trim();
        if (heard.length > 0) {
          landWords(heard, 'end');
          clearSendAfter();
        }
        setMicState('idle');
        setLivePartial('');
        publishEnd();
        useUiStore.getState().pushError(errorCopy.failed('dictation'), {
          detail: `${message}${heard.length > 0 ? ' — kept what was heard' : ''}`,
        });
      },
      (message: string): void => {
        // Preview or tidy-up only: optional, so logged and never shown — the
        // recording carries on and the words still land (spec/07 § Dictation
        // into the composer).
        console.error(`[patch-voice] no live words: ${message}`);
      },
      { engine, tidy },
    );
  }

  async function retryFailedClip(clip?: string): Promise<void> {
    const uri = clip ?? failedClip;
    // The chip is idle-only; the pill's Try again may run after the composer is gone.
    if (!uri || (clip === undefined && micState !== 'idle')) return;
    setMicState('transcribing');
    const token = sessionTokenRef.current;
    if (token !== null) useDictationSessionStore.getState().setPhase(token, 'transcribing');
    try {
      const t = await transcribeClip(uri);
      if (t.length === 0) {
        useUiStore
          .getState()
          .pushError(errorCopy.title('nothingHeard'), { detail: 'Recording kept' });
        if (token !== null)
          useDictationSessionStore
            .getState()
            .setPhase(token, 'error', 'no speech recognised — recording kept');
        return;
      }
      setFailedClip(null);
      keptClipRef.current = false;
      landWords(t);
      publishEnd();
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('transcription'), {
        detail: `${(e as Error).message} — recording kept`,
      });
      if (token !== null)
        useDictationSessionStore
          .getState()
          .setPhase(
            token,
            'error',
            `transcription failed: ${(e as Error).message} — recording kept`,
          );
    } finally {
      setMicState('idle');
    }
  }

  async function commitDictation(): Promise<void> {
    if (adopted !== null && adopted.phase === 'listening') {
      adopted.controls.stop();
      return;
    }
    const handle = dictationRef.current;
    dictationRef.current = null;
    if (!handle) {
      setMicState('idle');
      setLivePartial('');
      publishEnd();
      return;
    }
    setMicState('transcribing');
    {
      const token = sessionTokenRef.current;
      if (token !== null) useDictationSessionStore.getState().setPhase(token, 'transcribing');
    }
    const epoch = dictationEpochRef.current;
    const superseded = (): boolean => discardedRef.current || epoch !== dictationEpochRef.current;
    try {
      const outcome = await handle.finish(true);
      // Clear was pressed while the upload was in flight (and maybe a new
      // dictation begun since): this result belongs to nobody now.
      if (superseded()) return;
      // Every no-text outcome names its own cause. NO FALLBACK: none of them
      // is allowed to be a silent no-op, because a dictation that appears to
      // do nothing is indistinguishable from a broken microphone.
      switch (outcome.kind) {
        case 'text': {
          // Append into the composer's own draft, editable before send —
          // never auto-sent (spec/07 § "Dictation into the composer").
          // The keyboard stays down: the words are ready to send as they
          // are, and a tap on the input brings it back to edit them.
          // At the caret, which then sits just after the words.
          landWords(outcome.text);
          break;
        }
        case 'no-audio':
          useUiStore
            .getState()
            .pushError(errorCopy.title('nothingRecorded'), { detail: 'The mic never started' });
          break;
        case 'too-short':
          useUiStore.getState().pushError(errorCopy.title('tooShort'), {
            detail: `${(outcome.ms / 1000).toFixed(1)}s`,
          });
          break;
        case 'no-speech':
          useUiStore.getState().pushError(errorCopy.title('nothingHeard'));
          break;
        case 'failed':
          // Keep the recording: the chip below the field retries it, and so
          // does the pill if the composer has gone.
          setFailedClip(outcome.uri);
          keepFailedClip(outcome.uri, outcome.reason);
          clearSendAfter();
          useUiStore.getState().pushError(errorCopy.failed('transcription'), {
            detail: `${outcome.reason} — recording kept`,
          });
          break;
        case 'partial': {
          // The recogniser died at the end: keep what it heard, editable, and
          // never auto-send a possibly truncated message.
          landWords(outcome.text, 'end');
          clearSendAfter();
          useUiStore
            .getState()
            .pushError(errorCopy.failed('dictation'), { detail: outcome.reason });
          break;
        }
        // Only reachable if the session had already been finished elsewhere:
        // nothing to land and nothing to report.
        case 'discarded':
          break;
      }
      if (sendAfterDictationRef.current) {
        clearSendAfter();
        // Whatever is in the box now — typed text plus anything just heard.
        // A no-text outcome has already said why above. A composer that has
        // gone sends what landed in its draft.
        if (mountedRef.current) submitRef.current();
        else void sendLandedDraft(chatId);
      }
    } catch (e) {
      // A dictation that was cleared (or replaced) failing late is no one's
      // business now — and must not reset the NEXT dictation's send-after flag.
      if (superseded()) return;
      clearSendAfter();
      useUiStore.getState().pushError(errorCopy.failed('transcription'), { detail: e as Error });
    } finally {
      if (!superseded()) {
        setMicState('idle');
        setLivePartial('');
        // A kept recording keeps its session, for Try again.
        if (!keptClipRef.current) publishEnd();
      }
    }
  }

  // A recording whose read failed stays as a session in the error phase until
  // it is read again or discarded, so the pill can offer Try again.
  const keptClipRef = React.useRef(false);
  function keepFailedClip(uri: string, reason: string): void {
    keptClipRef.current = true;
    const token = sessionTokenRef.current;
    if (token === null) return;
    const st = useDictationSessionStore.getState();
    st.setControls(token, {
      stop: () => undefined,
      cancel: () => {
        keptClipRef.current = false;
        setFailedClip(null);
        publishEnd();
      },
      retry: () => void retryFailedClip(uri),
    });
    st.setPhase(token, 'error', reason);
  }
  // Dictation mode (spec/07 § Dictation mode): long-press the mic → Keep
  // dictating, and it stays open — each time the speaker finishes what they
  // said is sent as its own message and it keeps listening. Tapping the mic or the
  // clear control ends it. Not a call: nothing speaks back.
  const [dictModeOn, setDictModeOn] = React.useState(false);
  const [dictPending, setDictPending] = React.useState(0);
  const dictModeRef = React.useRef<DictationModeHandle | null>(null);
  function stopDictationMode(): void {
    const h = dictModeRef.current;
    dictModeRef.current = null;
    setLivePartial('');
    setDictModeOn(false);
    setDictPending(0);
    if (h) void h.stop();
  }
  function startDictMode(): void {
    // The pause is a shared setting; the store is normally loaded at launch.
    if (useSettingsStore.getState().data === null) {
      void useSettingsStore
        .getState()
        .load()
        .then(() => {
          if (useSettingsStore.getState().data === null) {
            const why = useSettingsStore.getState().error ?? 'unknown error';
            useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: why });
            return;
          }
          startDictMode();
        });
      return;
    }
    if (!ensureDictationReady(chatId)) return;
    const prefs = useSettingsStore.getState().data!.preferences;
    Keyboard.dismiss();
    inputRef.current?.blur();
    setDictModeOn(true);
    const factory = dictationModeFactory ?? startDictationMode;
    dictModeRef.current = factory(
      {
        onText: (t: string): void => {
          const cur = d.draftRef.current;
          d.updateDraft(cur.trim().length > 0 ? `${cur.trimEnd()} ${t}` : t);
          submitRef.current({ dictated: true });
        },
        onBusy: (n: number): void => setDictPending(n),
        onPartial: (t: string): void => setLivePartial(t),
        onError: (message: string): void => {
          useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: message });
        },
      },
      {
        chatId: dictationChatId ?? chatId,
        segmenter: dictationSpeechSettings(prefs),
        turnDetection: prefs.dictationTurnDetection,
      },
    );
  }
  React.useEffect(() => stopDictationMode, [chatId]);
  /** Discard the in-flight dictation (Clear button) — never lands any text. */
  function cancelDictation(): void {
    if (adopted !== null) {
      sendAfterAdoptedRef.current = false;
      adopted.controls.cancel();
      return;
    }
    clearSendAfter();
    discardedRef.current = true;
    dictationEpochRef.current += 1;
    const handle = dictationRef.current;
    dictationRef.current = null;
    setMicState('idle');
    setLivePartial('');
    keptClipRef.current = false;
    publishEnd();
    if (handle) void handle.finish(false);
  }
  // A taken-over dictation reads as this composer's own while it runs.
  const adoptedMic: MicState | null =
    adopted === null
      ? null
      : adopted.phase === 'listening'
        ? 'recording'
        : adopted.phase === 'transcribing'
          ? 'transcribing'
          : null;
  const shownMic = adoptedMic ?? micState;
  const shownPartial = adoptedMic !== null ? adopted!.partial : livePartial;
  const shownSince = adoptedMic !== null ? adopted!.startedAt : undefined;
  return {
    micState: shownMic,
    livePartial: shownPartial,
    /** The mic is recording, or dictation mode is hearing words: the input is painted over by the mirror. */
    livePreviewOn: shownMic !== 'idle' || shownPartial !== '',
    /** When a taken-over dictation began; undefined for this composer's own. */
    since: shownSince,
    dictModeOn,
    dictPending,
    failedClip,
    discardClip: (): void => setFailedClip(null),
    rootRef,
    checkInWindow,
    beginDictation,
    commitDictation,
    cancelDictation,
    stopDictationMode,
    startDictMode,
    retryFailedClip,
    /** Send pressed mid-dictation: end it and send once the words have landed. */
    requestSend(): void {
      if (adoptedMic !== null) {
        sendAfterAdoptedRef.current = true;
        if (adoptedMic === 'recording') adopted!.controls.stop();
        return;
      }
      sendAfterDictationRef.current = true;
      if (!editing && !isNewChatDraft && transcribingRowRef.current === null) {
        transcribingRowRef.current = showTranscribing(chatId);
      }
      if (micState === 'recording') void commitDictation();
    },
  };
}
