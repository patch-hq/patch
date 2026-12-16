import type { ChatMessageEvent } from '../events.js';
import type { SystemLineOf } from '../line.js';

/** What started a turn: a job's source as the sender stamped it, a hook's block, or a goal's follow-up. */
export interface TriggerFacts {
  job?: { name?: string | undefined; event?: Record<string, unknown> | undefined } | undefined;
  hookTrigger?: ChatMessageEvent['hookTrigger'];
  goalTrigger?: ChatMessageEvent['goalTrigger'];
}

/** The one place a turn's trigger becomes its line; every path that records a turn calls it. Undefined for a turn nothing typed started. */
export function triggerLineOf(t: TriggerFacts, body: string): SystemLineOf<'trigger'> | undefined {
  if (t.hookTrigger) {
    return {
      type: 'trigger',
      source: 'hook',
      detail: t.hookTrigger.hooks.map((h) => h.hookName).join(', '),
      body,
    };
  }
  if (t.goalTrigger) {
    const { kind, reason } = t.goalTrigger;
    return {
      type: 'trigger',
      source: 'goal',
      detail: reason,
      ...(kind !== undefined ? { step: kind } : {}),
      body,
    };
  }
  if (t.job?.name !== undefined) {
    return {
      type: 'trigger',
      source: 'job',
      detail: t.job.name,
      ...(t.job.event !== undefined ? { event: t.job.event } : {}),
      body,
    };
  }
  return undefined;
}
