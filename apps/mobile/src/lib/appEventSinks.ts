// The two things that keep app events: the on-device problem log (failures,
// one sentence each) and the opt-in usage stats (counts).

import { onAppEvent } from './appEvents';
import { recordProblem } from './problemLog';
import { recordUsage } from './usageStats';

let stop: (() => void) | null = null;

/** Start keeping events. Safe to call again; `stopAppEventSinks` ends it. */
export function startAppEventSinks(): void {
  stop ??= onAppEvent((event) => {
    switch (event.type) {
      case 'call.failed':
        recordProblem('call', event.detail);
        break;
      case 'voice.problem':
        recordProblem('voice', event.detail);
        break;
      case 'dictation.failed':
        recordProblem('dictation', event.detail);
        break;
      case 'update.failed':
        recordProblem('update', event.detail);
        break;
    }
    recordUsage(event);
  });
}

export function stopAppEventSinks(): void {
  stop?.();
  stop = null;
}
