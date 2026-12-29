// patch/todo.md § Features to add — "todo list": a managing feature that keeps
// the agent focused. The agent tracks work via its native TodoWrite tool; the
// host mirrors that list onto chat state and, when a turn settles with nothing
// left to do, fires the NEXT still-pending todo back into the chat as a fresh
// turn ("so it doesn't get distracted"). This guards the two pure pieces:
//   - parseTodoWriteArgs: TodoWrite tool args → normalised TodoItem[] | null
//   - selectNextTodo: (list, lastFired) → advance decision (fire/clear/stalled)
//   - markTodoStarted: honest status for an item a turn ran on but didn't finish

import { describe, it, expect } from 'vitest';
import {
  buildTodoEditNote,
  buildTodoFireNote,
  carryTodoAttachments,
  markTodoStarted,
  parseTodoWriteArgs,
  selectNextTodo,
  TODO_PREFIX,
  keepCompletedHistory,
} from '../src/todos.js';
import type { TodoItem } from '@patch/wire';

describe('parseTodoWriteArgs', () => {
  it('normalises TodoWrite args (content → text, keeps status, drops activeForm)', () => {
    const out = parseTodoWriteArgs({
      todos: [
        { content: 'write the parser', status: 'completed', activeForm: 'Writing the parser' },
        { content: 'wire the host', status: 'in_progress', activeForm: 'Wiring the host' },
        { content: 'ship it', status: 'pending', activeForm: 'Shipping it' },
      ],
    });
    expect(out).toEqual([
      { text: 'write the parser', status: 'completed' },
      { text: 'wire the host', status: 'in_progress' },
      { text: 'ship it', status: 'pending' },
    ] satisfies TodoItem[]);
  });

  it('accepts an empty list (the agent cleared its todos)', () => {
    expect(parseTodoWriteArgs({ todos: [] })).toEqual([]);
  });

  it('returns null (declines to mirror) when args are not the TodoWrite shape', () => {
    // NO FALLBACK: malformed input is declined, never coerced into fake todos.
    expect(parseTodoWriteArgs(null)).toBeNull();
    expect(parseTodoWriteArgs({})).toBeNull();
    expect(parseTodoWriteArgs({ todos: 'nope' })).toBeNull();
    expect(parseTodoWriteArgs({ todos: [{ content: 'x' }] })).toBeNull(); // missing status
    expect(parseTodoWriteArgs({ todos: [{ status: 'pending' }] })).toBeNull(); // missing content
    expect(parseTodoWriteArgs({ todos: [{ content: 'x', status: 'weird' }] })).toBeNull();
    expect(parseTodoWriteArgs({ todos: [{ content: '', status: 'pending' }] })).toBeNull(); // empty text
  });
});

describe('selectNextTodo', () => {
  const t = (text: string, status: TodoItem['status']): TodoItem => ({ text, status });

  it('fires the first incomplete todo when nothing has been fired yet', () => {
    const todos = [t('a', 'completed'), t('b', 'pending'), t('c', 'pending')];
    expect(selectNextTodo(todos, null)).toEqual({ action: 'fire', text: 'b', occurrence: 0 });
  });

  it('treats in_progress as incomplete (the head that still needs doing)', () => {
    const todos = [t('a', 'completed'), t('b', 'in_progress'), t('c', 'pending')];
    expect(selectNextTodo(todos, null)).toEqual({ action: 'fire', text: 'b', occurrence: 0 });
  });

  it('does NOT re-fire the same head todo it already fired (no nag loop)', () => {
    // The agent worked on "b" but did not complete it (e.g. it asked the user a
    // question). The head-incomplete is still "b" and we already fired it — leave
    // it for the user instead of firing "b" at the agent again, and name it so
    // the caller can show that a turn was spent on it.
    const todos = [t('a', 'completed'), t('b', 'pending'), t('c', 'pending')];
    expect(selectNextTodo(todos, { text: 'b', occurrence: 0 })).toEqual({
      action: 'stalled',
      text: 'b',
      occurrence: 0,
    });
  });

  it('reports a stalled head that is already in progress too (no re-fire)', () => {
    const todos = [t('a', 'completed'), t('b', 'in_progress'), t('c', 'pending')];
    expect(selectNextTodo(todos, { text: 'b', occurrence: 0 })).toEqual({
      action: 'stalled',
      text: 'b',
      occurrence: 0,
    });
  });

  it('advances to the next todo once the previously-fired one is completed', () => {
    const todos = [t('a', 'completed'), t('b', 'completed'), t('c', 'pending')];
    expect(selectNextTodo(todos, { text: 'b', occurrence: 0 })).toEqual({
      action: 'fire',
      text: 'c',
      occurrence: 0,
    });
  });

  it('clears the fired marker when every todo is complete', () => {
    const todos = [t('a', 'completed'), t('b', 'completed')];
    expect(selectNextTodo(todos, 'b')).toEqual({ action: 'clear' });
  });

  it('fires the second of two items with identical text once the first is completed', () => {
    const todos = [t('a', 'completed'), t('a', 'pending')];
    // Fired earlier as the first of two pending 'a's (one 'a' follows it).
    expect(selectNextTodo(todos, { text: 'a', occurrence: 1 })).toEqual({
      action: 'fire',
      text: 'a',
      occurrence: 0,
    });
  });

  it('still reports the duplicate as stalled when that very occurrence was fired', () => {
    const todos = [t('a', 'completed'), t('a', 'pending')];
    expect(selectNextTodo(todos, { text: 'a', occurrence: 0 })).toEqual({
      action: 'stalled',
      text: 'a',
      occurrence: 0,
    });
  });

  it('does nothing for an empty list', () => {
    expect(selectNextTodo([], null)).toEqual({ action: 'clear' });
  });
});

describe('markTodoStarted', () => {
  const t = (text: string, status: TodoItem['status']): TodoItem => ({ text, status });

  it('promotes a stalled pending item to in_progress (a turn WAS spent on it)', () => {
    // The bug: the host fires "b", the agent runs a whole turn on it and never
    // calls TodoWrite, so the surface goes on reading "b" as pending — i.e. not
    // started — for ever. `in_progress` is the honest reading of what happened.
    const todos = [t('a', 'completed'), t('b', 'pending'), t('c', 'pending')];
    expect(markTodoStarted(todos, { text: 'b', occurrence: 0 })).toEqual([
      t('a', 'completed'),
      t('b', 'in_progress'),
      t('c', 'pending'),
    ]);
  });

  it('never marks anything completed, and leaves the rest of the list alone', () => {
    // NO FALLBACK: a finished turn is not evidence the item is done.
    const todos = [t('b', 'pending'), t('c', 'pending')];
    const out = markTodoStarted(todos, { text: 'b', occurrence: 0 });
    expect(out?.some((i) => i.status === 'completed')).toBe(false);
    expect(out?.[1]).toEqual(t('c', 'pending'));
    expect(todos[0]).toEqual(t('b', 'pending')); // input not mutated
  });

  it('returns null when there is nothing to change', () => {
    const todos = [t('b', 'in_progress'), t('c', 'pending')];
    expect(markTodoStarted(todos, { text: 'b', occurrence: 0 })).toBeNull(); // already in progress
    expect(markTodoStarted(todos, { text: 'gone', occurrence: 0 })).toBeNull(); // item no longer on the list
    expect(markTodoStarted([], { text: 'b', occurrence: 0 })).toBeNull();
  });

  it('promotes the requested occurrence when a list repeats an item text', () => {
    const todos = [t('b', 'completed'), t('b', 'pending')];
    expect(markTodoStarted(todos, { text: 'b', occurrence: 0 })).toEqual([
      t('b', 'completed'),
      t('b', 'in_progress'),
    ]);
    expect(markTodoStarted(todos, { text: 'b', occurrence: 1 })).toBeNull();
  });

  it('promotes only the first match when a list repeats an item text', () => {
    const todos = [t('b', 'pending'), t('b', 'pending')];
    expect(markTodoStarted(todos, { text: 'b', occurrence: 1 })).toEqual([
      t('b', 'in_progress'),
      t('b', 'pending'),
    ]);
  });
});

describe('buildTodoFireNote', () => {
  it('tells the agent the fired line is its own TodoWrite item and to close it out', () => {
    const block = buildTodoFireNote('sweep the "yard"');
    expect(block.startsWith('[Note: Todo item fired]\n')).toBe(true);
    expect(block.endsWith('[End note]\n\n')).toBe(true);
    expect(block).not.toContain('system-reminder');
    expect(block).toContain('TodoWrite');
    expect(block).toContain('in_progress');
    expect(block).toContain('completed');
    // Quotes in the item text can't break out of the block.
    expect(block).toContain(JSON.stringify('sweep the "yard"'));
  });
});

describe('TODO_PREFIX', () => {
  it('is the data marker that rides the fired turn (parity with [wake])', () => {
    expect(TODO_PREFIX).toBe('[todo] ');
  });
});

describe('todo items with attachments', () => {
  const ref = { id: 'a1', name: 'shot.png', mimeType: 'image/png', kind: 'image' as const };

  it('fires the head item with its attachments', () => {
    const todos: TodoItem[] = [{ text: 'fix this', status: 'pending', attachments: [ref] }];
    expect(selectNextTodo(todos, null)).toEqual({
      action: 'fire',
      text: 'fix this',
      occurrence: 0,
      attachments: [ref],
    });
  });

  it('carries attachments to the matching duplicate, not the first one', () => {
    const prev: TodoItem[] = [
      { text: 'x', status: 'completed' },
      { text: 'x', status: 'pending', attachments: [ref] },
    ];
    const next: TodoItem[] = [
      { text: 'x', status: 'completed' },
      { text: 'x', status: 'in_progress' },
    ];
    expect(carryTodoAttachments(next, prev)).toEqual([
      { text: 'x', status: 'completed' },
      { text: 'x', status: 'in_progress', attachments: [ref] },
    ]);
  });

  it('keeps attachments when the agent rewrites its list with TodoWrite', () => {
    const prev: TodoItem[] = [
      { text: 'fix this', status: 'pending', attachments: [ref] },
      { text: 'other', status: 'pending' },
    ];
    const next: TodoItem[] = [
      { text: 'fix this', status: 'in_progress' },
      { text: 'other', status: 'pending' },
    ];
    expect(carryTodoAttachments(next, prev)).toEqual([
      { text: 'fix this', status: 'in_progress', attachments: [ref] },
      { text: 'other', status: 'pending' },
    ]);
  });

  it('tells the agent an item has files attached in the edit reminder', () => {
    const out = buildTodoEditNote([{ text: 'x', status: 'pending', attachments: [ref] }], 'person');
    expect(out).toContain('1 attached');
  });
});

describe('keepCompletedHistory', () => {
  it('keeps finished items the new list dropped, ahead of it', () => {
    const prev = [
      { text: 'a', status: 'completed' as const },
      { text: 'b', status: 'pending' as const },
    ];
    const next = [{ text: 'c', status: 'pending' as const }];
    expect(keepCompletedHistory(next, prev)).toEqual([prev[0], next[0]]);
  });
  it('does not repeat an item the new list still names, nor keep unfinished ones', () => {
    const prev = [
      { text: 'a', status: 'completed' as const },
      { text: 'b', status: 'in_progress' as const },
    ];
    const next = [{ text: 'a', status: 'completed' as const }];
    expect(keepCompletedHistory(next, prev)).toEqual(next);
  });
});

describe('keepCompletedHistory reused text', () => {
  it('keeps the earlier completed record when the same text comes back pending', () => {
    const prev = [
      { text: 'Run tests', status: 'completed' as const },
      { text: 'Commit', status: 'completed' as const },
    ];
    const next = [{ text: 'Run tests', status: 'pending' as const }];
    expect(keepCompletedHistory(next, prev)).toEqual([prev[0], prev[1], next[0]]);
  });
  it('keeps every earlier completed duplicate when reopened', () => {
    const prev = [
      { text: 'Run tests', status: 'completed' as const },
      { text: 'Run tests', status: 'completed' as const },
    ];
    const next = [{ text: 'Run tests', status: 'in_progress' as const }];
    expect(keepCompletedHistory(next, prev)).toEqual([prev[0], prev[1], next[0]]);
  });
  it('skips only as many history entries as the new list repeats as completed', () => {
    const prev = [
      { text: 'Run tests', status: 'completed' as const },
      { text: 'Run tests', status: 'completed' as const },
    ];
    const next = [
      { text: 'Run tests', status: 'completed' as const },
      { text: 'Run tests', status: 'pending' as const },
    ];
    expect(keepCompletedHistory(next, prev)).toEqual([prev[0], ...next]);
  });
});

describe('keepCompletedHistory clearing', () => {
  it('an empty list clears the history', () => {
    expect(keepCompletedHistory([], [{ text: 'a', status: 'completed' }])).toEqual([]);
  });
});

describe('stalled detection survives history merges of the same text', () => {
  const done: TodoItem = { text: 'Fix tests', status: 'completed' };
  const open: TodoItem = { text: 'Fix tests', status: 'pending' };

  it('stays stalled when more completed history of the same text is prepended', () => {
    const first = selectNextTodo(keepCompletedHistory([open], [done]), null);
    if (first.action !== 'fire') throw new Error('expected fire');
    const lastFired = { text: first.text, occurrence: first.occurrence };
    const merged = keepCompletedHistory([open], [done, done, done]);
    expect(selectNextTodo(merged, lastFired).action).toBe('stalled');
  });

  it('still fires the second of two pending items after the first completes', () => {
    const first = selectNextTodo([open, open], null);
    if (first.action !== 'fire') throw new Error('expected fire');
    const merged = keepCompletedHistory([done, open], [done]);
    expect(selectNextTodo(merged, { text: first.text, occurrence: first.occurrence }).action).toBe(
      'fire',
    );
  });
});
