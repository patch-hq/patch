import type { ChatMessageEvent } from '../events.js';
import type { SystemLine } from '../line.js';
import { legacyLine, storedLine } from './legacyLine.js';

/**
 * What a `chat.message` is as a transcript line, or null for a person's message or the agent's
 * reply. The one place a record becomes a line: the typed `line` when the record has one, else
 * what older records say through their separate fields and text.
 */
export function lineOf(e: ChatMessageEvent): SystemLine | null {
  return e.line ? storedLine(e.line) : legacyLine(e);
}

/**
 * A line that draws no row of its own: the turn that sends a goal's agent on (`step` is set), whose
 * story is the `goal` line beside it. The entry stays in the transcript; layout leaves its row out.
 */
export function isQuietLine(line: SystemLine): boolean {
  return line.type === 'trigger' && line.source === 'goal' && line.step !== undefined;
}
