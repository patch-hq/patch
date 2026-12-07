// Waiting for the call's audio route (spec/07 § Call sounds). A call rings
// until Android has said where its audio is (earpiece, speaker or a headset),
// and the microphone does not open before: so the line is ready on the route
// it keeps, and the connected cue is heard there. NO FALLBACK: a route Android never reports is
// an error the caller surfaces, not a call that carries on silently.

import { useVoiceStore } from '../stores/voiceStore';

/** Longest Android is given to settle the route before the call is called failed. */
export const ROUTE_SETTLE_TIMEOUT_MS = 5000;

/** Resolves once the active call's route has settled; rejects if Android does not report one in time. */
export function waitForCallRoute(timeoutMs: number = ROUTE_SETTLE_TIMEOUT_MS): Promise<void> {
  if (useVoiceStore.getState().callRoute !== null) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer);
      unsubscribe();
    };
    const unsubscribe = useVoiceStore.subscribe((s) => {
      if (s.callRoute !== null) {
        done();
        resolve();
      } else if (s.activeSession === null) {
        done();
        reject(new Error('the call ended before its audio route settled'));
      }
    });
    const timer = setTimeout(() => {
      done();
      reject(new Error('Android did not report the call’s audio route'));
    }, timeoutMs);
  });
}
