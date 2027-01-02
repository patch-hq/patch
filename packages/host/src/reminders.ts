// What a chat's agent is told of a change made outside its turns, as notes on its next one.

import { noteFor } from './notes.js';

/**
 * The note that tells the agent its chat's goal was set,
 * replaced or cleared (spec/04 § Goals; `null` = cleared). Prefixed onto its
 * next turn, once per change.
 */
export function buildGoalNote(goal: string | null): string {
  return goal === null ? noteFor('note.goal-cleared') : noteFor('note.goal-set', { goal });
}

/**
 * The recurring note carrying the chat's own reminder text
 * (spec/04 § Reminders), re-injected on the chat's cadence.
 */
export function buildPeriodicReminder(text: string): string {
  return noteFor('note.periodic-reminder', { reminder: text });
}

/**
 * The note that tells the agent its chat was hidden or shown
 * (spec/04 § Hidden), prefixed onto its next turn like a permission-mode
 * change is surfaced: the agent keeps working either way, it just knows
 * whether the user is watching the chat in their list.
 */
export function buildHiddenNote(state: 'hidden' | 'shown'): string {
  return noteFor(state === 'hidden' ? 'note.hidden' : 'note.shown');
}
