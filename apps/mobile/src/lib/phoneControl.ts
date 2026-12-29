// Experimental phone control: a chat's `patch_phone` tool arrives here as a
// `phone.control` event (spec/06 § patch_phone) and presses a media key, through
// the PatchMediaKey native module (plugins/withPhoneControl.js).
//
// NO FALLBACK: a failed command is shown to the user as an error.

import { NativeModules, Platform } from 'react-native';
import type { PhoneCommand } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';
import { errorCopy } from '@patch/wire';

interface PatchMediaKeyNativeModule {
  send(action: string): Promise<void>;
}

function mediaKey(): PatchMediaKeyNativeModule {
  if (Platform.OS !== 'android') throw new Error('media keys are only available on Android');
  const mod = NativeModules['PatchMediaKey'] as PatchMediaKeyNativeModule | undefined;
  if (!mod) throw new Error('the PatchMediaKey native module is missing from this build');
  return mod;
}

/** Carry out one command. Rejects on failure; `handlePhoneControl` reports it. */
export async function runPhoneCommand(command: PhoneCommand): Promise<void> {
  // A server from before it refused the other kinds still relays them.
  if (command.kind !== 'media') throw new Error(`Patch does not carry out "${command.kind}"`);
  // Android gives the key to the newest media session. During a pause that is the call's own, which would resume it
  // and open the microphone.
  if (useVoiceStore.getState().callPaused !== null)
    throw new Error('A call is paused on this phone. Resume or end it first.');
  return mediaKey().send(command.action);
}

export function handlePhoneControl(command: PhoneCommand): void {
  runPhoneCommand(command).catch((err: unknown) => {
    useUiStore
      .getState()
      .pushError(errorCopy.title('phoneControlFailed'), { detail: err as Error });
  });
}
