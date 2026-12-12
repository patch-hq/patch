// One message run on a provider's session, as the envelopes it says: for the callers that want a single prompt answered, not a chat.

import { TurnStoppedError } from '../turnStopped.js';
import type { SdkEnvelope } from '../sdkBackend.js';
import type { ClaudeOutput } from './claude/ClaudeSession.js';
import type { ProviderSession, SessionEvent, SessionMessage } from './session.js';

/** Send `message`, say what the agent says until it is idle, then end the session. A failure or an early exit throws; an abort ends the turn. */
export async function* runOverSession(
  session: ProviderSession,
  message: SessionMessage,
  signal: AbortSignal,
): AsyncGenerator<SdkEnvelope> {
  const events: SessionEvent[] = [];
  let wake: (() => void) | undefined;
  let gone = false;
  session.onEvent((event) => {
    if (event.type === 'exited') gone = true;
    events.push(event);
    wake?.();
  });
  const stop = (): void => void session.stop().catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  try {
    session.send(message);
    for (;;) {
      for (let event = events.shift(); event !== undefined; event = events.shift()) {
        if (event.type === 'output') yield* (event.output as ClaudeOutput).envelopes;
        else if (event.type === 'failed') throw event.failure.error;
        else if (event.type === 'exited') throw new Error('The agent exited before finishing');
        else if (event.type === 'idle') {
          if (signal.aborted) throw new TurnStoppedError();
          return;
        }
      }
      await new Promise<void>((resolve) => (wake = resolve));
      wake = undefined;
    }
  } finally {
    signal.removeEventListener('abort', stop);
    session.close();
    while (!gone) await new Promise<void>((resolve) => (wake = resolve));
  }
}
