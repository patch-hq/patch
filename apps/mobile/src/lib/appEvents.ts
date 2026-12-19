// What happened in the app, said once by the feature it happened in. The
// problem log and the usage stats each listen for the events they keep; a
// feature never calls either of them.

import type { CALL_FAILURE_STAGES } from '@patch/wire';

export type AppEvent =
  | { type: 'call.started'; engines: string[] }
  | { type: 'call.failed'; stage: (typeof CALL_FAILURE_STAGES)[number]; detail: string }
  | { type: 'call.completed'; lengthMs: number }
  | { type: 'voice.problem'; detail: string }
  | { type: 'dictation.started'; engine: string }
  | { type: 'dictation.failed'; detail: string }
  | { type: 'update.applied' }
  | { type: 'update.failed'; detail: string }
  | { type: 'crash' };

type Listener = (event: AppEvent) => void;

const listeners = new Set<Listener>();

/** Listen to every event; returns the way to stop. */
export function onAppEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Say that something happened. A listener that throws is reported and the
 * others still hear it: an event is never allowed to break the action it
 * describes.
 */
export function emitAppEvent(event: AppEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (err) {
      console.error(`app event ${event.type}: a listener failed: ${(err as Error).message}`);
    }
  }
}
