// The headless task that keeps this phone's JS timers running while a call is up
// (PatchVoiceAudioServiceModule.kt `holdJsAwake`). React Native fires no JS timer
// while the app is in the background unless a headless task is active, and a
// call runs on timers: the socket that brings the reply, its reconnect and
// heartbeat, and a direct call's engines. The task does nothing itself; its
// promise never settles, and the native side ends it when the call's service
// stops.

import { AppRegistry } from 'react-native';

export const CALL_AWAKE_TASK = 'PatchCallAwake';

export function defineCallAwakeTask(): void {
  AppRegistry.registerHeadlessTask(CALL_AWAKE_TASK, () => () => new Promise<void>(() => undefined));
}
