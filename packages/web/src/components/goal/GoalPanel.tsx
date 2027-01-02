import { useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  goalLineStates,
  goalNote,
  goalStep,
  removeLine,
  setLineText,
  shiftLine,
  splitLine,
  tickLine,
  type GoalLine,
  type GoalLines,
  type GoalSetView,
} from '@patch/wire';
import { newGoalLineId, useGoalOutline } from '@patch/client';
import { openRef } from '../../lib/open.js';
import { GoalLineRow, type LineMove } from './GoalLineRow.js';

/** Where the caret goes after an edit that moved it to another line. */
interface Caret {
  id: string;
  at: 'start' | 'end';
}

/** The goal's steps as one outline to type in (spec/14 § Goal). */
export function GoalPanel({
  chatId,
  set,
}: {
  chatId: string;
  set: GoalSetView | null;
}): JSX.Element {
  const { lines, edit } = useGoalOutline(chatId, set);
  const states = useMemo(() => goalLineStates(set), [set]);
  const note = set && goalNote(set);
  const current = set && goalStep(set).id;
  const fields = useRef(new Map<string, HTMLTextAreaElement>());
  const [caret, setCaret] = useState<Caret | null>(
    set === null ? { id: lines[0]!.id, at: 'end' } : null,
  );

  useLayoutEffect(() => {
    if (current !== null) fields.current.get(current)?.scrollIntoView({ block: 'center' });
    // Only as it opens: a goal that moves on underneath must not move what is being read.
  }, []);
  useLayoutEffect(() => {
    const field = caret && fields.current.get(caret.id);
    if (!field) return;
    field.focus();
    const at = caret.at === 'start' ? 0 : field.value.length;
    field.setSelectionRange(at, at);
  }, [caret]);

  const put = (next: GoalLines, to?: Caret): void => {
    edit(next);
    if (to) setCaret(to);
  };
  const move = (line: GoalLine, what: LineMove): void => {
    switch (what.kind) {
      case 'text':
        return put(setLineText(lines, line.id, what.text));
      case 'split': {
        const next = splitLine(lines, line.id, what.pieces, newGoalLineId);
        return put(next.lines, { id: next.focus, at: what.caret });
      }
      case 'shift':
        return put(shiftLine(lines, line.id, what.by));
      case 'remove': {
        const next = removeLine(lines, line.id);
        return put(next.lines, { id: next.focus, at: 'end' });
      }
      case 'go': {
        const to = lines[lines.indexOf(line) + what.by];
        return to && setCaret({ id: to.id, at: 'end' });
      }
      case 'tick':
        return put(tickLine(lines, line.id, what.done));
    }
  };

  return (
    <ul className="goal-outline" data-testid="goal-outline">
      {lines.map((line) => (
        <GoalLineRow
          key={line.id}
          line={line}
          state={
            line.done === undefined ? (states.get(line.id) ?? 'todo') : line.done ? 'done' : 'todo'
          }
          placeholder={lines.length === 1 ? 'What should get done?' : ''}
          field={(el) => {
            if (el) fields.current.set(line.id, el);
            else fields.current.delete(line.id);
          }}
          onMove={(what) => move(line, what)}
        >
          {note && line.id === current ? (
            <p className="goal-note" data-testid="goal-note">
              <b>{note.label}</b> {note.text}
              {note.judgeChatId !== null ? (
                <button
                  type="button"
                  className="goal-open"
                  data-testid="goal-judge-open"
                  onClick={() => openRef({ kind: 'chat', chatId: note.judgeChatId! })}
                >
                  View review
                </button>
              ) : null}
            </p>
          ) : null}
        </GoalLineRow>
      ))}
    </ul>
  );
}
