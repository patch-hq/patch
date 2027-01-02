// What a call or timer push does (spec/15 § Incoming call, spec/16 § Timers and alarms;
// RingWakeTaskService.kt). Whoever holds this phone's push token can send one, so it carries
// nothing to ring with: it wakes the app's JS, closed or not, and the phone rings for what the
// server says is ringing over the phone's own connection.

import { AppRegistry, AppState } from 'react-native';
import { timerRingText } from '@patch/wire';
import { CALL_RING_MS, ringingFor } from '@patch/wire/call-model';

export const RING_WAKE_TASK = 'PatchRingWake';

/** Resolves when `holds`, or after as long as a call can ring. */
function until(
  store: { subscribe(changed: () => void): () => void },
  holds: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (holds()) return resolve();
    const done = (): void => {
      off();
      clearTimeout(limit);
      resolve();
    };
    const off = store.subscribe(() => {
      if (holds()) done();
    });
    const limit = setTimeout(done, CALL_RING_MS);
  });
}

/** What woke the app; a timer's push names its timer. */
export interface RingPush {
  kind: 'call' | 'call_ended' | 'timer';
  timerId?: string;
}

export async function wakeForRing({ kind, timerId }: RingPush): Promise<void> {
  // Loaded when a push needs them: this module is defined at the app's entry, ahead of the app.
  const { openLink } = await import('./bootstrap');
  const { startIncomingRing } = await import('./incomingRing');
  const { getWs } = await import('../api/ws');
  const { useVoiceStore } = await import('../stores/voiceStore');

  const callRinging = (): boolean =>
    ringingFor(useVoiceStore.getState().calls, 'mobile').length > 0;

  if (kind === 'call_ended') {
    // Still ringing here, so this phone's link missed the end: the greeting of a new one says what rings.
    if (!callRinging()) return;
    getWs().reconnectNow();
    return until(useVoiceStore, () => !callRinging());
  }
  if (timerId === undefined) startIncomingRing();
  let dialled = openLink();
  // A socket that slept with the phone may be dead without knowing it, and finding out takes
  // longer than a new one.
  if (!dialled && !callRinging() && AppState.currentState !== 'active') {
    getWs().reconnectNow();
    dialled = true;
  }
  if (timerId !== undefined) return matchTimerRing(timerId, dialled);
  // The task lasts until no call is ringing: it is what keeps the link and JS timers running
  // meanwhile, so an answer elsewhere stops the ring and a decline here reaches the host.
  await until(useVoiceStore, callRinging);
  if (!callRinging()) console.warn('call push: no host has a call ringing; not ringing');
  await until(useVoiceStore, () => !callRinging());
}

/**
 * Ring for the timer, or stop, as the server says it is. A link just `dialled` is asked
 * afresh: its greeting carries every timer. An open one has kept the list current.
 */
async function matchTimerRing(timerId: string, dialled: boolean): Promise<void> {
  const { useTimersStore } = await import('@patch/client');
  const { ringModule } = await import('./ringModule');
  const unheard = (dialled ? useTimersStore.getState() : useTimersStore.getInitialState()).timers;
  const heard = (): boolean => useTimersStore.getState().timers !== unheard;
  await until(useTimersStore, heard);
  if (!heard()) {
    console.error(`timer push: the server did not answer; timer ${timerId} left as it was`);
    return;
  }
  const timer = useTimersStore.getState().timers.find((t) => t.id === timerId);
  if (timer?.state === 'ringing') {
    const { title, body } = timerRingText(timer);
    await ringModule()?.ringTimer(timerId, title, body);
  } else {
    await ringModule()?.endTimerRing(timerId);
  }
}

export function defineRingWakeTask(): void {
  AppRegistry.registerHeadlessTask(RING_WAKE_TASK, () => wakeForRing);
}
