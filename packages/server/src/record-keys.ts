// What the worker threads share with the rest of the record: how keys are written and what makes two events the
// same event. No runtime imports, so a worker that loads this does not load the wire schemas.

import type { WireEvent } from '@patch/wire';

/** Keys sort as text, so numbers are padded; `-1`, the lowest a turn boundary takes, becomes zero. */
export function pad(n: number): string {
  return String(n + 1).padStart(12, '0');
}

/** What an event is, apart from its content: two things at one seq is a fault, one thing twice an update. */
export function identityOf(event: WireEvent): string {
  switch (event.type) {
    case 'chat.message':
      return `message ${event.role}`;
    case 'chat.tool_call':
    case 'chat.tool_result':
      return `${event.type} ${event.callId}`;
    case 'chat.artifact':
      return `${event.type} ${event.artifactId}`;
    case 'chat.tool_run_summary':
      return `${event.type} ${event.callIds.join(',')}`;
    case 'chat.voice_handoff':
      return `${event.type} ${event.handoffId}`;
    default:
      return event.type;
  }
}
