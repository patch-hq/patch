// patch/todo.md § Features to add — "todo list": a managing feature that keeps
// the agent focused. The agent tracks its work with Claude Code's native
// TodoWrite tool; the host observes those tool calls, mirrors the list onto
// chat state, and — when a turn settles with items still pending — fires the
// next pending item back into the chat as a fresh `[todo]` turn. Working the
// list one focused turn at a time is what stops the agent getting distracted.
//
// This module holds the two PURE pieces (no I/O), so they're trivially testable
// and the host wiring in chatRunner stays thin.

import type { AttachmentRef, TodoItem } from '@patch/wire';
import { noteFor } from './notes.js';

/** Data marker on a fired todo turn — parity with `[wake]` (self-wake). */
export const TODO_PREFIX = '[todo] ';

const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed']);

/**
 * Normalise a native TodoWrite tool call's args into our `TodoItem[]`, or
 * `null` when the args aren't the expected shape. NO FALLBACK: malformed input
 * is declined (the caller leaves the existing list untouched and logs), never
 * coerced into fabricated todos. TodoWrite's `activeForm` is dropped — the
 * host only needs the item text and its status.
 */
export function parseTodoWriteArgs(args: unknown): TodoItem[] | null {
  if (typeof args !== 'object' || args === null) return null;
  const raw = (args as { todos?: unknown }).todos;
  if (!Array.isArray(raw)) return null;
  const out: TodoItem[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null;
    const content = (item as { content?: unknown }).content;
    const status = (item as { status?: unknown }).status;
    if (typeof content !== 'string' || content.trim() === '') return null;
    if (typeof status !== 'string' || !TODO_STATUSES.has(status)) return null;
    out.push({ text: content, status: status as TodoItem['status'] });
  }
  return out;
}

/** Who rewrote a chat's task list from outside its agent's session. */
export type TodoEditor = 'person' | 'agent';

const STATUS_LABEL: Record<TodoItem['status'], string> = {
  pending: 'pending',
  in_progress: 'in progress',
  completed: 'completed',
};

/**
 * Build the note that tells the agent its task list was rewritten from outside
 * its session (spec/02 § Task list), prefixed onto the chat's next turn. The
 * agent's native TodoWrite state can only be written by the agent itself, so
 * this is the entire mechanism: state the list, instruct it to adopt it. Item
 * text is JSON.stringify'd so quotes/newlines can't break the numbered list.
 */
export function buildTodoEditNote(todos: TodoItem[], by: TodoEditor): string {
  const who = by === 'person' ? 'The user' : 'Another agent';
  if (todos.length === 0) return noteFor('note.todo-list-emptied', { who });
  return noteFor('note.todo-list-updated', {
    who,
    items: todos
      .map(
        (t, i) =>
          `${i + 1}. [${STATUS_LABEL[t.status]}] ${JSON.stringify(t.text)}${
            t.attachments?.length ? ` (${t.attachments.length} attached, sent when it fires)` : ''
          }`,
      )
      .join('\n'),
  });
}

/**
 * The note that rides a fired `[todo]` turn (spec/02 § Task
 * list). Without it the turn is a bare `[todo] <text>` line that never tells the
 * agent the line IS one of its own TodoWrite items — so it does the work, never
 * calls TodoWrite, and the item reads `pending` for ever. Recorded as its own
 * `chat.note` entry ahead of the turn.
 */
export function buildTodoFireNote(text: string): string {
  return noteFor('note.todo-fired', { item: JSON.stringify(text) });
}

/**
 * Identifies one list item when texts may repeat: its text plus how many items
 * of the same text FOLLOW it (0 = last). Counted from the tail because
 * `keepCompletedHistory` prepends completed history ahead of the agent's list,
 * so a head-based count would shift whenever history grows.
 */
export interface TodoRef {
  text: string;
  occurrence: number;
}

export type AdvanceDecision =
  | { action: 'fire'; text: string; occurrence: number; attachments?: AttachmentRef[] }
  | { action: 'clear' }
  | { action: 'stalled'; text: string; occurrence: number };

/** How many items after `index` share its text (stable when history is prepended). */
function occurrenceAt(todos: TodoItem[], index: number): number {
  let n = 0;
  for (let i = index + 1; i < todos.length; i++) if (todos[i]!.text === todos[index]!.text) n++;
  return n;
}

/**
 * Decide what to do with a chat's todo list when its turn settles.
 *
 * - No incomplete item left (or empty list) → `clear`: reset the fired-marker so
 *   a later list that reuses the same text can fire again.
 * - The head incomplete item is the one we already fired (`lastFired`) →
 *   `stalled`: a whole turn was spent on it and it came back incomplete (the
 *   agent likely asked the user a question / got stuck). Do NOT re-fire — that
 *   would nag the agent in a loop and steamroll the user's turn. Leave it for
 *   the user, but say on the list that it was started (`markTodoStarted`).
 * - Otherwise → `fire` the head incomplete item's text (progress was made, or
 *   nothing has been fired yet). `in_progress` counts as incomplete.
 */
export function selectNextTodo(todos: TodoItem[], lastFired: TodoRef | null): AdvanceDecision {
  const index = todos.findIndex((t) => t.status !== 'completed');
  if (index === -1) return { action: 'clear' };
  const head = todos[index]!;
  const occurrence = occurrenceAt(todos, index);
  if (lastFired && head.text === lastFired.text && occurrence === lastFired.occurrence) {
    return { action: 'stalled', text: head.text, occurrence };
  }
  return head.attachments && head.attachments.length > 0
    ? { action: 'fire', text: head.text, occurrence, attachments: head.attachments }
    : { action: 'fire', text: head.text, occurrence };
}

/**
 * The agent's TodoWrite carries no attachments, so mirroring its list would
 * strip the files a user queued with an item. Carry them over from the previous
 * list onto the item with the same text and occurrence.
 */
export function carryTodoAttachments(next: TodoItem[], prev: TodoItem[]): TodoItem[] {
  return next.map((t, ni) => {
    const occurrence = occurrenceAt(next, ni);
    const match = prev.find((p, pi) => p.text === t.text && occurrenceAt(prev, pi) === occurrence);
    if (!match?.attachments?.length) return t;
    return { ...t, attachments: match.attachments };
  });
}

/**
 * Keep the history. The agent's TodoWrite replaces its whole list, so a fresh
 * batch drops everything it finished earlier. The mirror keeps those completed
 * items (ahead of the new list, oldest first) so the chat's task list reads as
 * a record of what was done; an empty list is the agent clearing it, and clears
 * the history too. An item the new list repeats as completed is not duplicated.
 */
export function keepCompletedHistory(next: TodoItem[], prev: TodoItem[]): TodoItem[] {
  if (next.length === 0) return next;
  // Only a completed item the new list repeats AS completed stands in for its
  // history entry (one entry per repeat). A re-opened item (pending/in_progress)
  // keeps its earlier completed record.
  const repeated = new Map<string, number>();
  for (const t of next) {
    if (t.status === 'completed') repeated.set(t.text, (repeated.get(t.text) ?? 0) + 1);
  }
  const history = prev.filter((t) => {
    if (t.status !== 'completed') return false;
    const left = repeated.get(t.text) ?? 0;
    if (left === 0) return true;
    repeated.set(t.text, left - 1);
    return false;
  });
  return history.length === 0 ? next : [...history, ...next];
}

/**
 * Promote a stalled item from `pending` to `in_progress`, or `null` when there
 * is nothing to change. A turn was demonstrably spent on this item, so showing
 * it as `pending` — never started — is a lie. NO FALLBACK in the other
 * direction: an item is never marked `completed` on the host's say-so; only
 * the agent or the user closes one out.
 */
export function markTodoStarted(todos: TodoItem[], ref: TodoRef): TodoItem[] | null {
  const index = todos.findIndex(
    (t, i) => t.text === ref.text && occurrenceAt(todos, i) === ref.occurrence,
  );
  if (index === -1 || todos[index]!.status !== 'pending') return null;
  return todos.map((t, i) => (i === index ? { ...t, status: 'in_progress' } : t));
}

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
