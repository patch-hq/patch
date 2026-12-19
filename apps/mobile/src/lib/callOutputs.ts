// Waiting for the call's audio outputs (spec/07 § Call sounds). A call rings until
// Android has said where its audio is, and the microphone does not open before:
// so the line is ready on the output it keeps, and the connected cue is heard
// there. NO FALLBACK: an output Android never reports is an error the caller
// surfaces, not a call that carries on silently.

import { outputsReady, useVoiceStore, type CallOutputs } from '../stores/voiceStore';

/** Longest Android is given to report the call's output before the call is called failed. */
const OUTPUTS_TIMEOUT_MS = 5000;

/** Resolves once Android has reported the call's output; rejects if it does not in time or the call ends first. */
export function waitForCallOutputs(timeoutMs: number = OUTPUTS_TIMEOUT_MS): Promise<void> {
  if (outputsReady(useVoiceStore.getState().callOutputs)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer);
      unsubscribe();
    };
    const unsubscribe = useVoiceStore.subscribe((s) => {
      if (outputsReady(s.callOutputs)) {
        done();
        resolve();
      } else if (s.activeSession === null) {
        done();
        reject(new Error('the call ended before Android reported its audio'));
      }
    });
    const timer = setTimeout(() => {
      done();
      reject(new Error('Android did not report the call’s audio output'));
    }, timeoutMs);
  });
}

/** The ids of the headsets (Bluetooth or wired outputs) Android offers. */
function headsets(o: CallOutputs | null): Set<string> {
  return new Set(
    (o?.outputs ?? []).filter((x) => x.kind === 'bluetooth' || x.kind === 'wired').map((x) => x.id),
  );
}

/**
 * What a change in the offered outputs means for the call (spec/07 § Pause): a
 * headset leaving pauses it and one arriving resumes a call that pause held.
 * Nothing is known to have left before the first report, nor across the switch between
 * Android's call and the phone's own list (a paused call's), whose ids differ.
 */
export function headsetChange(
  before: CallOutputs | null,
  after: CallOutputs,
): 'left' | 'arrived' | null {
  if (before === null || (before.watching === true) !== (after.watching === true)) return null;
  const had = headsets(before);
  const has = headsets(after);
  if ([...had].some((id) => !has.has(id))) return 'left';
  return [...has].some((id) => !had.has(id)) ? 'arrived' : null;
}
