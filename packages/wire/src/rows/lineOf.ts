import type { ChatMessageEvent } from '../events.js';
import type { SystemLine, SystemLineOf } from '../line.js';
import type { WebhookDelivery } from '../webhook-delivery.js';
import { legacyLine, storedLine } from './legacyLine.js';
import { firstLine } from './lineText.js';

/**
 * What a `chat.message` is as a transcript line, or null for a person's message or the agent's
 * reply. The one place a record becomes a line: the typed `line` when the record has one, else
 * what older records say through their separate fields and text.
 */
export function lineOf(e: ChatMessageEvent): SystemLine | null {
  return e.line ? storedLine(e.line) : legacyLine(e);
}

/** The opening prompt a job's spawn action gave its chat: the record does not mark it, the chat's job link does. */
export function jobSpawnLine(content: string): SystemLine {
  return { type: 'trigger', source: 'job', detail: firstLine(content), body: content };
}

/** A chat's subscription or watch delivering a webhook request: a job fire that says who sent it. */
export function webhookDeliveryLine(
  content: string,
  webhook: WebhookDelivery,
): SystemLineOf<'trigger'> {
  return { type: 'trigger', source: 'job', detail: firstLine(content), webhook, body: content };
}

/**
 * A line that draws no row of its own: the turn that sends a goal's agent on (`step` is set), whose
 * story is the `goal` line beside it. The entry stays in the transcript; layout leaves its row out.
 */
export function isQuietLine(line: SystemLine): boolean {
  return line.type === 'trigger' && line.source === 'goal' && line.step !== undefined;
}
