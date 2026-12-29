import React from 'react';
import { Dimensions, Keyboard, type TextInputInstance, type ViewInstance } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { errorCopy } from '@patch/wire';
import { dictationEngineFor } from '../../lib/dictationEngine';
import { appendWords, registerReveal, registerWordSink } from '../../lib/dictationWords';
import { dictationSession, useDictationSessionStore } from '../../lib/dictationSession';
import { startDictation, warmDictation } from '../../lib/dictation';
import type { startDictationMode } from '../../lib/dictationMode';
import { joinQuotes, splitQuotes } from '../../lib/composerQuotes';
import { ensureDictationReady } from '../../lib/voiceReadiness';
import { useUiStore } from '../../stores/uiStore';
import type { ComposerDraft } from './useComposerDraft';
import type { SendFlags } from './useSendPipeline';
import { useDictationMode, withSettings } from './useDictationMode';
import { insertDictation, useUnreadReads } from '@patch/client';
import { usePaneActive } from '../../lib/workspace';

export type MicState = 'idle' | 'recording' | 'transcribing';

/**
 * Dictation into this composer (spec/07 § Dictation into the composer): the
 * mic fills the draft, editable, and never sends by itself. The recording is
 * the app's (lib/dictationSession), not this composer's: this hook starts it,
 * takes its words through a sink, and shows it while it is the composer the
 * words are going to. A message editor dictates under its own key and, having
 * nowhere for words to go once it has gone, releases the mic when it unmounts.
 *
 * Tap toggles, hold talks. The hold commits on the raw touch end, never
 * `onPressOut`: React Native fires that on leaving the press rect too, so a few
 * px of finger drift would commit the clip mid-word.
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
  const key = editing ? `edit:${chatId}` : chatId;
  const session = useDictationSessionStore((st) =>
    st.session?.target.key === key ? st.session : null,
  );
  const held = useUnreadReads((st) =>
    Object.values(st.reads).some((r) => r.target === key && r.row === undefined),
  );
  const mode = useDictationMode({
    chatId,
    dictationChatId,
    d,
    inputRef,
    submitRef,
    factory: dictationModeFactory,
  });
  const { rootRef, checkInWindow } = useComposerVisibility(key, editing, inputRef);

  // Resolve mic permission + the recording audio mode BEFORE the user ever
  // presses, so the engine has nothing to await before the microphone opens
  // (lib/dictation.ts § TIMING). Rejections are not surfaced from here: this is
  // speculative work on a screen the user may never dictate from, and the
  // authoritative permission failure is reported by the press path.
  React.useEffect(() => {
    void warmDictation().catch(() => undefined);
  }, []);

  // The session lands its words here while this composer is on screen for its key.
  const dRef = React.useRef(d);
  dRef.current = d;
  React.useEffect(
    () =>
      registerWordSink(key, {
        take(words, where) {
          const cur = dRef.current;
          cur.updateDraft((text) => {
            if (where === 'end') {
              const next = appendWords(text, words);
              cur.placeCaret(splitQuotes(next).body.length);
              return next;
            }
            const split = splitQuotes(text);
            const landed = insertDictation(split.body, cur.cursorPos, words);
            cur.placeCaret(landed.caret);
            return joinQuotes(split.quotes, landed.text);
          });
        },
        submit: () => submitRef.current(),
      }),
    [key],
  );
  React.useEffect(
    () => (editing ? () => dictationSession.release(key) : undefined),
    [key, editing],
  );

  const partial = session?.partial;
  React.useEffect(() => {
    if (partial !== undefined) checkInWindow();
  }, [partial]);

  function beginDictation(): void {
    // spec/07 § Dictation engines: the engine is an account setting. It is
    // loaded at launch; a press that beats it waits for it.
    withSettings((settings) => {
      let picked: ReturnType<typeof dictationEngineFor>;
      try {
        picked = dictationEngineFor(settings.preferences.voiceConfig.dictation, {
          surfaceId: settings.devices.find((dev) => dev.isCurrent)?.surfaceId,
          deviceDictation: settings.preferences.deviceDictation,
        });
      } catch (e) {
        useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: e as Error });
        return;
      }
      // Dictation on a backend this chat's host has no key for is refused at the
      // press, not after the user has spoken (the host refuses it too). The
      // phone's recogniser needs no key.
      if (picked.engine !== 'phone' && !ensureDictationReady(chatId)) return;
      // Dictating is talking, not typing: put the keyboard away so the listening
      // strip and the live words have the room (spec/07 § Dictation into the
      // composer). The input is not locked — tapping it brings the keyboard back.
      Keyboard.dismiss();
      inputRef.current?.blur();
      dictationSession.start({
        target: { key, draft: isNewChatDraft, label },
        chatId: dictationChatId ?? chatId,
        ...picked,
        editor: editing,
        factory: dictationFactory,
      });
    });
  }

  const micState: MicState =
    session?.phase === 'listening'
      ? 'recording'
      : session?.phase === 'transcribing'
        ? 'transcribing'
        : 'idle';
  /** Once Send is pressed the transcript's row has the dictation: its words and how it is going. */
  const inInput = micState !== 'idle' && session?.row === null;
  const livePartial = inInput ? session.partial : mode.partial;
  return {
    micState,
    livePartial,
    /** This composer says how the dictation is going. */
    lineOn: mode.on || inInput,
    /** The mic is recording, or dictation mode is hearing words: the input is painted over by the mirror. */
    livePreviewOn: inInput || livePartial !== '',
    /** When the recording began, so the wave counts from then even if this composer came later. */
    since: micState !== 'idle' ? session?.startedAt : undefined,
    dictModeOn: mode.on,
    dictPending: mode.pending,
    /** A recording for this input could not be read yet (and has no Send pressed): Send sends it once it is. */
    wordsHeld: held,
    /** Why the live words stopped while the recording goes on. */
    notice: micState === 'recording' && session?.notice ? session.notice : null,
    rootRef,
    checkInWindow,
    beginDictation,
    commitDictation: dictationSession.stop,
    cancelDictation: dictationSession.cancel,
    stopDictationMode: mode.stop,
    startDictMode: mode.start,
    requestSend: () => dictationSession.requestSend(key),
  };
}

/**
 * Tells the session whether this composer is where its words would be seen:
 * mounted, on the focused screen (a stack screen stays mounted underneath
 * another) and inside the window (not scrolled out). While none is, the pill
 * stands in; tapping it focuses a showing-but-scrolled-away composer, or
 * navigates to one that is covered.
 */
function useComposerVisibility(
  key: string,
  editing: boolean,
  inputRef: React.RefObject<TextInputInstance | null>,
) {
  const paneActive = usePaneActive();
  const rootRef = React.useRef<ViewInstance>(null);
  const [focused, setFocused] = React.useState(true);
  const [inWindow, setInWindow] = React.useState(true);
  const checkInWindow = React.useCallback((): void => {
    rootRef.current?.measureInWindow((x, y, w, h) => {
      const win = Dimensions.get('window');
      setInWindow(y + h > 0 && y < win.height && x + w > 0 && x < win.width);
    });
  }, []);
  useFocusEffect(
    React.useCallback(() => {
      if (!paneActive) return;
      setFocused(true);
      checkInWindow();
      const unreveal = editing ? undefined : registerReveal(key, () => inputRef.current?.focus());
      return () => {
        setFocused(false);
        unreveal?.();
      };
    }, [key, editing, paneActive]),
  );
  // An editor is never covered by the pill: it releases the mic when it goes.
  const shown = editing || (focused && inWindow);
  React.useEffect(() => (shown ? dictationSession.composerShown(key) : undefined), [key, shown]);
  return { rootRef, checkInWindow };
}
