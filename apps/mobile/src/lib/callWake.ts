// What a call push does (spec/15 § Incoming call; CallWakeTaskService.kt). Whoever holds
// this phone's push token can send one, so it carries nothing to ring with: it wakes the
// app's JS, closed or not, and the phone rings when the host's record of the call arrives
// over its own connection (incomingRing.ts). The task lasts until no call is ringing: it
// is what keeps the link and JS timers running meanwhile, so an answer elsewhere stops the
// ring and a decline here reaches the host.

import { AppRegistry, AppState } from 'react-native';
import { CALL_RING_MS, ringingFor } from '@patch/wire/call-model';

export const CALL_WAKE_TASK = 'PatchCallWake';

export async function wakeForCall(): Promise<void> {
  // Loaded when a push needs them: this module is defined at the app's entry, ahead of the app.
  const { openLink } = await import('./bootstrap');
  const { startIncomingRing } = await import('./incomingRing');
  const { getWs } = await import('../api/ws');
  const { useVoiceStore } = await import('../stores/voiceStore');

  const ringing = (): boolean => ringingFor(useVoiceStore.getState().calls, 'mobile').length > 0;
  /** Resolves when `ringing()` is `wanted`, or after as long as a call can ring. */
  const until = (wanted: boolean): Promise<void> =>
    new Promise((resolve) => {
      if (ringing() === wanted) return resolve();
      const done = (): void => {
        off();
        clearTimeout(limit);
        resolve();
      };
      const off = useVoiceStore.subscribe(() => {
        if (ringing() === wanted) done();
      });
      const limit = setTimeout(done, CALL_RING_MS);
    });

  startIncomingRing();
  const opened = openLink();
  // A socket that slept with the phone may be dead without knowing it, and finding out takes
  // longer than a new one.
  if (!opened && !ringing() && AppState.currentState !== 'active') getWs().reconnectNow();
  await until(true);
  if (!ringing()) console.warn('call push: no host has a call ringing; not ringing');
  await until(false);
}

export function defineCallWakeTask(): void {
  AppRegistry.registerHeadlessTask(CALL_WAKE_TASK, () => wakeForCall);
}
