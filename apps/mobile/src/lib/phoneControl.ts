// Experimental phone control: a chat's `patch_phone` tool arrives here as a
// `phone.control` event (spec/06 § patch_phone) and is carried out on this
// phone. Media keys go through the PatchMediaKey native module
// (plugins/withPhoneControl.js); a podcast link is a web page the link router
// allows (src/lib/linkRouter.ts); an APK is downloaded only once the person
// holding the phone says yes, and Android's installer then asks again.
//
// NO FALLBACK: a failed command is shown to the user as an error.

import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { Linking, NativeModules, Platform } from 'react-native';
import { confirm } from './dialogs';
import { browserPage } from './linkRouter';
import type { PhoneCommand } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';
import { errorCopy } from '@patch/wire';

const FLAG_GRANT_READ_URI_PERMISSION = 1;
const APK_MIME = 'application/vnd.android.package-archive';

interface PatchMediaKeyNativeModule {
  send(action: string): Promise<void>;
}

function mediaKey(): PatchMediaKeyNativeModule {
  if (Platform.OS !== 'android') throw new Error('media keys are only available on Android');
  const mod = NativeModules['PatchMediaKey'] as PatchMediaKeyNativeModule | undefined;
  if (!mod) throw new Error('the PatchMediaKey native module is missing from this build');
  return mod;
}

async function install(apkUrl: string, label: string): Promise<void> {
  const host = new URL(browserPage(apkUrl)).host;
  if (!(await confirm(`Install ${label}?`, 'Download', `It will be downloaded from ${host}.`)))
    return;
  const dir = FileSystem.cacheDirectory;
  if (!dir) throw new Error('no cache directory to download into');
  const slug = label.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 40);
  const target = `${dir}phone-control-${slug}-${Date.now()}.apk`;
  const result = await FileSystem.downloadAsync(apkUrl, target);
  if (result.status !== 200) throw new Error(`the download answered HTTP ${result.status}`);
  const contentUri = await FileSystem.getContentUriAsync(target);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: contentUri,
    flags: FLAG_GRANT_READ_URI_PERMISSION,
    type: APK_MIME,
  });
}

/** Carry out one command. Rejects on failure; `handlePhoneControl` reports it. */
export async function runPhoneCommand(command: PhoneCommand): Promise<void> {
  switch (command.kind) {
    case 'media':
      return mediaKey().send(command.action);
    case 'podcast':
      return Linking.openURL(browserPage(command.url));
    case 'install':
      return install(command.apkUrl, command.label);
  }
}

export function handlePhoneControl(command: PhoneCommand): void {
  runPhoneCommand(command).catch((err: unknown) => {
    useUiStore
      .getState()
      .pushError(errorCopy.title('phoneControlFailed'), { detail: err as Error });
  });
}
