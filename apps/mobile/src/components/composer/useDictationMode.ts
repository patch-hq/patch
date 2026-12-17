import React from 'react';
import { Keyboard, type TextInputInstance } from 'react-native';
import { errorCopy } from '@patch/wire';
import { dictationSpeechSettings } from '@patch/wire/dictation-segmenter';
import { startDictationMode, type DictationModeHandle } from '../../lib/dictationMode';
import { ensureDictationReady } from '../../lib/voiceReadiness';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUiStore } from '../../stores/uiStore';
import type { ComposerDraft } from './useComposerDraft';
import type { SendFlags } from './useSendPipeline';

type Settings = NonNullable<ReturnType<typeof useSettingsStore.getState>['data']>;

/** Run `go` with the account settings: at once when loaded, else once they have loaded (or say why they cannot). */
export function withSettings(go: (settings: Settings) => void): void {
  const settings = useSettingsStore.getState().data;
  if (settings !== null) {
    go(settings);
    return;
  }
  void useSettingsStore
    .getState()
    .load()
    .then(() => {
      const loaded = useSettingsStore.getState().data;
      if (loaded === null) {
        const why = useSettingsStore.getState().error ?? 'unknown error';
        useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: why });
        return;
      }
      go(loaded);
    });
}

/**
 * Dictation mode (spec/07 § Dictation mode): long-press the mic → Keep
 * dictating, and it stays open — each time the speaker finishes what they said
 * is sent as its own message and it keeps listening. Tapping the mic or the
 * clear control ends it, as does leaving the chat. Not a call: nothing speaks
 * back. It is not a dictation session: no pill, and it ends with the composer.
 */
export function useDictationMode({
  chatId,
  dictationChatId,
  d,
  inputRef,
  submitRef,
  factory,
}: {
  chatId: string;
  dictationChatId: string | null | undefined;
  d: ComposerDraft;
  inputRef: React.RefObject<TextInputInstance | null>;
  submitRef: React.RefObject<(flags?: SendFlags) => void>;
  factory?: typeof startDictationMode;
}) {
  const [on, setOn] = React.useState(false);
  const [pending, setPending] = React.useState(0);
  const [partial, setPartial] = React.useState('');
  const handleRef = React.useRef<DictationModeHandle | null>(null);
  function stop(): void {
    const h = handleRef.current;
    handleRef.current = null;
    setPartial('');
    setOn(false);
    setPending(0);
    if (h) void h.stop();
  }
  function start(): void {
    withSettings((settings) => {
      if (!ensureDictationReady(chatId)) return;
      const prefs = settings.preferences;
      Keyboard.dismiss();
      inputRef.current?.blur();
      setOn(true);
      handleRef.current = (factory ?? startDictationMode)(
        {
          onText: (t: string): void => {
            const cur = d.draftRef.current;
            d.updateDraft(cur.trim().length > 0 ? `${cur.trimEnd()} ${t}` : t);
            submitRef.current({ dictated: true });
          },
          onBusy: setPending,
          onPartial: setPartial,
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
    });
  }
  React.useEffect(() => stop, [chatId]);
  return { on, pending, partial, start, stop };
}
