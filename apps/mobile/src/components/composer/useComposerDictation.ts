// Dictation into the composer (spec/07 § "Dictation into the composer"): the mic
// streams live into the input, the words land in the draft on gesture-end and
// are never auto-sent; long-press the mic for dictation mode, which sends each
// finished utterance as its own message. A dictation outlives this composer: the
// session published to dictationSessionStore carries on and its words land in
// the draft it started in. Read lib/dictation.ts before touching this — a fast
// tap or release must never silently drop the note.

import React from 'react';
import {
  Dimensions,
  Keyboard,
  useWindowDimensions,
  type ScrollViewInstance,
  type TextInputInstance,
  type ViewInstance,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { errorCopy } from '@patch/wire';
import { useSettingsStore } from '../../stores/settingsStore';
import { useDictationSessionStore } from '../../stores/dictationSessionStore';
import { useUiStore } from '../../stores/uiStore';
import type { ChatRow } from '../../stores/types';
import { space } from '../../lib/theme';
import { deriveChatTitle } from '../../lib/labels';
import { joinQuotes, splitQuotes } from '../../lib/composerQuotes';
import {
  COMPOSER_MAX_HEIGHT,
  dictationMaxHeight,
} from '../../lib/composerHeight';
import {
  startDictation,
  transcribeClip,
  warmDictation,
  type DictationHandle,
} from '../../lib/dictation';
import { insertDictation } from '../../lib/dictationInsert';
import { dictationEngineFor } from '../../lib/dictationEngine';
import { dictationSpeechSettings } from '@patch/wire/dictation-segmenter';
import { startDictationMode, type DictationModeHandle } from '../../lib/dictationMode';
import { ensureDictationReady } from '../../lib/voiceReadiness';
import {
  appendWords,
  landDictatedWords,
  registerReveal,
  registerWordSink,
} from '../../lib/dictationWords';
import { FIELD_PAD_LEFT } from './constants';

export interface DictationParams {
  chatId: string;
  isNewChatDraft: boolean;
  edit: { onChange(text: string): void } | undefined;
  editRef: React.MutableRefObject<unknown>;
  row: ChatRow | undefined;
  body: string;
  cursorPos: number;
  draftRef: React.MutableRefObject<string>;
  updateDraft(next: string | ((cur: string) => string)): void;
  pendingCursorRef: React.MutableRefObject<number | null>;
  inputRef: React.RefObject<TextInputInstance | null>;
  /** Sends the draft as it stands (dictation sends through the same path as the button). */
  submitRef: React.MutableRefObject<() => void>;
  dictationChatId?: string | null;
  dictationFactory?: typeof startDictation;
  dictationModeFactory?: typeof startDictationMode;
}

export function useComposerDictation({
  chatId,
  isNewChatDraft,
  edit,
  editRef,
  row,
  body,
  cursorPos,
  draftRef,
  updateDraft,
  pendingCursorRef,
  inputRef,
  submitRef,
  dictationChatId,
  dictationFactory,
  dictationModeFactory,
}: DictationParams) {
  const [micState, setMicState] = React.useState<'idle' | 'recording' | 'transcribing'>('idle');
  // The live/interim transcript, shown inside the input while recording. Cleared the instant a dictation ends (commit or cancel) — the
  // committed text takes over `draft` instead.
  const [livePartial, setLivePartial] = React.useState('');
  // The words shown so far, readable from callbacks that outlive a render: a
  // failed dictation keeps them in the draft instead of dropping them.
  const livePartialRef = React.useRef('');
  livePartialRef.current = livePartial;
  // How far the input has scrolled, so the chip mirror drawn over it scrolls
  // with it — otherwise a message past the height cap shows its top forever.
  const [inputScrollY, setInputScrollY] = React.useState(0);
  // Rendered height of the dictation mirror, so the input can grow to fit it.
  const mirrorScrollRef = React.useRef<ScrollViewInstance>(null);
  // Follow the newest words unless the user has scrolled up.
  const mirrorStickRef = React.useRef(true);
  const mirrorHeightRef = React.useRef(0);
  // Older words fade out at the top of the box once the text outgrows it.
  const [mirrorOverflows, setMirrorOverflows] = React.useState(false);
  // (No measured height any more: the mirror is laid out in normal flow while
  // dictating and the input fills it, so the box is sized in the same layout
  // pass as the text — no onLayout → setState → second render per line.)
  // Mic recording, or dictation mode with words being spoken: the input is painted over by the mirror.
  const livePreviewOn = micState !== 'idle' || livePartial !== '';
  // The interim words are drawn where the final ones will land: at the caret.
  const liveSplit = React.useMemo(() => {
    const pos = Math.min(cursorPos, body.length);
    const before = body.slice(0, pos);
    const after = body.slice(pos);
    return {
      before,
      after,
      lead: before.length > 0 && !/\s$/.test(before) ? ' ' : '',
      trail: after.length > 0 && !/^\s/.test(after) ? ' ' : '',
    };
  }, [body, cursorPos]);
  // The keyboard is away while dictating, so the field may take far more of
  // the screen than its typing cap before the words start scrolling.
  const { height: windowHeight } = useWindowDimensions();
  React.useEffect(() => {
    if (!livePreviewOn) mirrorStickRef.current = true;
  }, [livePreviewOn]);
  const inputMaxHeight = livePreviewOn ? dictationMaxHeight(windowHeight) : COMPOSER_MAX_HEIGHT;
  // Send pressed while dictating: the dictation ends and, once its transcript
  // lands in the draft, the whole draft goes out as one message.
  const sendAfterDictationRef = React.useRef(false);
  const dictationRef = React.useRef<DictationHandle | null>(null);
  // Recording whose transcription failed, kept for a retry.
  const [failedClip, setFailedClip] = React.useState<string | null>(null);
  // Set the instant Clear is pressed so a partial/result already in flight (an
  // onPartial call, or `finish()` resolving) is dropped instead of reviving
  // the just-discarded dictation.
  const discardedRef = React.useRef(false);
  // Bumped when a dictation begins and when one is cleared, so a commit still
  // in flight can tell it belongs to a session that is no longer the current
  // one — `discardedRef` alone is reset by the NEXT dictation.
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
  const mountedRef = React.useRef(true);
  const screenFocusedRef = React.useRef(true);
  const inWindowRef = React.useRef(true);
  const rootRef = React.useRef<ViewInstance>(null);
  function publishVisibility(): void {
    const token = sessionTokenRef.current;
    if (token === null) return;
    useDictationSessionStore
      .getState()
      .setVisible(token, mountedRef.current && screenFocusedRef.current && inWindowRef.current);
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
        label: row ? deriveChatTitle(row) : 'New chat',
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
    pendingCursorRef.current = splitQuotes(next).body.length;
    return next;
  }
  /**
   * Land dictated words. On screen they go in at the caret (or at the end);
   * after the composer has gone — or when the dictation was retargeted to a
   * chat created from the new-chat screen — into the draft they belong to.
   */
  function landWords(words: string, where: 'caret' | 'end' = 'caret'): void {
    const target = dictationTarget();
    if (mountedRef.current && !editRef.current && target.key === chatId) {
      if (where === 'end') {
        updateDraft((cur) => appendAtEnd(cur, words));
        return;
      }
      updateDraft((cur) => {
        const split = splitQuotes(cur);
        const landed = insertDictation(split.body, cursorPos, words);
        pendingCursorRef.current = landed.caret;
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
      if (sessionTokenRef.current !== null && !editRef.current) {
        // The dictation outlives this composer: the pill takes over.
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
    if (edit) return;
    return registerWordSink(chatId, (words) => updateDraft((cur) => appendAtEnd(cur, words)));
  }, [chatId, !!edit]);
  // The screen this composer is on can be covered by another (a stack screen
  // stays mounted underneath): the pill stands in for it. Tapping the pill
  // brings a showing-but-scrolled-away composer back, or navigates to one that
  // is covered.
  useFocusEffect(
    React.useCallback(() => {
      screenFocusedRef.current = true;
      publishVisibility();
      checkInWindow();
      const unreveal = edit
        ? () => undefined
        : registerReveal(chatId, () => inputRef.current?.focus());
      return () => {
        screenFocusedRef.current = false;
        publishVisibility();
        unreveal();
      };
    }, [chatId, !!edit]),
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
      useUiStore
        .getState()
        .pushError(errorCopy.title('micFailed'), { detail: (e as Error).message });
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
    if (!edit) publishBegin();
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
          sendAfterDictationRef.current = false;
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
          sendAfterDictationRef.current = false;
          useUiStore.getState().pushError(errorCopy.failed('transcription'), {
            detail: `${outcome.reason} — recording kept`,
          });
          break;
        case 'partial': {
          // The recogniser died at the end: keep what it heard, editable, and
          // never auto-send a possibly truncated message.
          landWords(outcome.text, 'end');
          sendAfterDictationRef.current = false;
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
        sendAfterDictationRef.current = false;
        // Whatever is in the box now — typed text plus anything just heard.
        // A no-text outcome has already said why above. A composer that has
        // gone sends nothing: its words are in the draft, unsent.
        if (mountedRef.current) submitRef.current();
      }
    } catch (e) {
      // A dictation that was cleared (or replaced) failing late is no one's
      // business now — and must not reset the NEXT dictation's send-after flag.
      if (superseded()) return;
      sendAfterDictationRef.current = false;
      useUiStore
        .getState()
        .pushError(errorCopy.failed('transcription'), { detail: (e as Error).message });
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
  const fieldPadLeft = edit ? space.md : FIELD_PAD_LEFT;
  const [dictPending, setDictPending] = React.useState(0);
  const dictModeRef = React.useRef<DictationModeHandle | null>(null);
  const dictatedSendRef = React.useRef(false);
  function stopDictationMode(): void {
    const h = dictModeRef.current;
    dictModeRef.current = null;
    setLivePartial('');
    setDictModeOn(false);
    setDictPending(0);
    if (h) void h.stop();
  }
  // Long-press the mic: the ways to dictate beyond a plain tap.
  const [micMenuOpen, setMicMenuOpen] = React.useState(false);
  const router = useRouter();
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
          const cur = draftRef.current;
          updateDraft(cur.trim().length > 0 ? `${cur.trimEnd()} ${t}` : t);
          // Dictation sends by itself; the chat must not jump to the bottom for it.
          dictatedSendRef.current = true;
          try {
            submitRef.current();
          } finally {
            dictatedSendRef.current = false;
          }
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
    sendAfterDictationRef.current = false;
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

  return {
    micState,
    livePartial,
    livePreviewOn,
    liveSplit,
    inputMaxHeight,
    mirrorScrollRef,
    mirrorStickRef,
    mirrorHeightRef,
    mirrorOverflows,
    setMirrorOverflows,
    inputScrollY,
    setInputScrollY,
    failedClip,
    setFailedClip,
    retryFailedClip,
    commitDictation,
    cancelDictation,
    beginDictation,
    dictModeOn,
    dictPending,
    stopDictationMode,
    micMenuOpen,
    setMicMenuOpen,
    startDictMode,
    fieldPadLeft,
    sendAfterDictationRef,
    dictatedSendRef,
    rootRef,
    checkInWindow,
    router,
  };
}
