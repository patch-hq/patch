import { Keyboard, type TextInputInstance } from 'react-native';
import type React from 'react';
import { usePreferencesStore, type AccountPreferences, type LinkedDevice } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { dictationEngineFor } from './dictationEngine';
import { dictationSession, type DictationTarget } from './dictationSession';
import type { startDictation } from './dictation';
import { ensureDictationReady } from './voiceReadiness';
import { useUiStore } from '../stores/uiStore';

type Settings = { preferences: AccountPreferences; devices: LinkedDevice[] };

function loadedSettings(): Settings | null {
  const { preferences, details } = usePreferencesStore.getState();
  return details === null || preferences === null
    ? null
    : { preferences, devices: details.devices };
}

/** Run `go` with the account settings: at once when loaded, else once they have loaded (or say why they cannot). */
export function withSettings(go: (settings: Settings) => void, unavailable?: () => void): void {
  const settings = loadedSettings();
  if (settings !== null) {
    go(settings);
    return;
  }
  void usePreferencesStore
    .getState()
    .load()
    .then(() => {
      const loaded = loadedSettings();
      if (loaded === null) {
        const why = usePreferencesStore.getState().error ?? 'unknown error';
        useUiStore.getState().pushError(errorCopy.title('loadSettingsFailed'), { detail: why });
        unavailable?.();
        return;
      }
      go(loaded);
    });
}

/**
 * Start a dictation into the input for `target` with the engine this device is set to (spec/07 § Dictation
 * engines). The one place a mic press becomes a session, for the composer and for every other box that dictates.
 */
export function beginDictation({
  target,
  chatId,
  editor,
  inputRef,
  factory,
  refused,
}: {
  target: DictationTarget;
  /** The chat the host binds the live words to (a draft has none of its own). */
  chatId: string;
  editor: boolean;
  /** The native input the words are for; a Pad's is in its page. */
  inputRef?: React.RefObject<TextInputInstance | null>;
  factory?: typeof startDictation;
  /** The dictation will not start, and the reason has been shown. */
  refused?: () => void;
}): void {
  // The engine is loaded at launch; a press that beats it waits for it.
  withSettings((settings) => {
    let picked: ReturnType<typeof dictationEngineFor>;
    try {
      picked = dictationEngineFor(settings.preferences.voiceConfig.dictation, {
        surfaceId: settings.devices.find((dev) => dev.isCurrent)?.surfaceId,
        deviceDictation: settings.preferences.deviceDictation,
      });
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: e as Error });
      refused?.();
      return;
    }
    // A backend this chat's host has no key for is refused at the press, not after the user has spoken
    // (the host refuses it too). The phone's recogniser needs no key.
    if (picked.engine !== 'phone' && !ensureDictationReady(chatId)) {
      refused?.();
      return;
    }
    // Dictating is talking, not typing: put the keyboard away so the listening strip and the live words have
    // the room. The input is not locked — tapping it brings the keyboard back.
    Keyboard.dismiss();
    inputRef?.current?.blur();
    dictationSession.start({ target, chatId, ...picked, editor, factory });
  }, refused);
}
