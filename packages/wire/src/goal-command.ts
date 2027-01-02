// `/goal` is Patch's, never Claude Code's own: a message is sent as it was typed by every surface, the
// CLI, the API and voice, and the host reads it here (spec/04 § Goals). A surface reads it only to
// clear the goal at once, since a clear sends nothing.

export interface GoalCommand {
  /** The step to add to the goal; null clears the goal. */
  goal: string | null;
  /** What remains to send as the turn; empty when only the command was typed. */
  message: string;
}

/** `/goal` followed by exactly one of these clears: it must never make a step called "clear". */
const CLEAR_WORDS = new Set(['clear', 'off', 'none', 'cancel', 'remove', 'stop']);

/**
 * Read `/goal` wherever it stands as a word of its own; null when the message has none. The step is the
 * text after it, and text before it stays part of the message.
 */
export function parseGoalCommand(message: string): GoalCommand | null {
  const text = message.trim();
  const m = /(^|\s)\/goal(?=\s|$)/i.exec(text);
  if (m === null) return null;
  const before = text.slice(0, m.index).trim();
  const rest = text.slice(m.index + m[0].length).trim();
  if (rest === '' || CLEAR_WORDS.has(rest.toLowerCase())) return { goal: null, message: before };
  return { goal: rest, message: before === '' ? rest : `${before} ${rest}` };
}

/** The command's entry in a surface's slash menu. */
export const GOAL_COMMAND_NAME = 'goal';
export const GOAL_COMMAND_DESCRIPTION = 'Add to the goal and start';
