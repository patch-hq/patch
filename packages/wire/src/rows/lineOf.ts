import type { ChatMessageEvent } from '../events.js';
import type { SystemLine } from '../line.js';
import { legacyLine } from './legacyLine.js';
import { firstLine } from './lineText.js';

/**
 * What a `chat.message` is as a transcript line, or null for a person's message or the agent's
 * reply. The one place a record becomes a line: the typed `line` when the record has one, else
 * what older records say through their separate fields and text.
 */
export function lineOf(e: ChatMessageEvent): SystemLine | null {
  return e.line ?? legacyLine(e);
}

/** The opening prompt a job's spawn action gave its chat: the record does not mark it, the chat's job link does. */
export function jobSpawnLine(content: string): SystemLine {
  return { type: 'trigger', source: 'job', detail: firstLine(content), body: content };
}
