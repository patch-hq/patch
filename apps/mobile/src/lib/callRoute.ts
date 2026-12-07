// Waiting for the call's audio route (spec/07 § Call sounds). A call rings
// while Android moves its audio to the speaker or a headset, and the
// connected cue is not played until it has: otherwise both come out of the
// earpiece and are never heard. NO FALLBACK: a route Android never reports is
// an error the caller surfaces, not a call that carries on silently.

import { useVoiceStore } from '../stores/voiceStore';

/** Longest Android is given to settle the route before the call is called failed. */
export const ROUTE_SETTLE_TIMEOUT_MS = 5000;

/** Resolves once the active call's route has settled; rejects if Android does not report one in time. */
export function waitForCallRoute(timeoutMs: number = ROUTE_SETTLE_TIMEOUT_MS): Promise<void> {
  if (useVoiceStore.getState().callRouteSettled) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer);
      unsubscribe();
    };
    const unsubscribe = useVoiceStore.subscribe((s) => {
      if (s.callRouteSettled) {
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
