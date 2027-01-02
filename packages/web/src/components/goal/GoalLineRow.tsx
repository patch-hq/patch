import type { ClipboardEvent, CSSProperties, JSX, KeyboardEvent, ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { GoalLine, GoalLineState } from '@patch/wire';

/** What a person did to a line. */
export type LineMove =
  | { kind: 'text'; text: string }
  | { kind: 'split'; pieces: string[]; caret: 'start' | 'end' }
  | { kind: 'shift'; by: -1 | 1 }
  | { kind: 'remove' }
  | { kind: 'go'; by: -1 | 1 }
  | { kind: 'tick'; done: boolean };

const STATE_LABEL: Record<GoalLineState, string> = {
  todo: 'To do',
  working: 'Working',
  reviewing: 'Reviewing',
  waiting: 'Waiting',
  done: 'Done',
};

/** Whether the field's text takes more than one row, so an arrow has somewhere to go within it. */
const wraps = (field: HTMLTextAreaElement): boolean =>
  field.clientHeight >= 2 * parseFloat(getComputedStyle(field).lineHeight);

function keyMove(e: KeyboardEvent<HTMLTextAreaElement>): LineMove | null {
  const field = e.currentTarget;
  const { value, selectionStart: from, selectionEnd: to } = field;
  if (e.nativeEvent.isComposing) return null;
  switch (e.key) {
    case 'Enter':
      return e.shiftKey
        ? null
        : { kind: 'split', pieces: [value.slice(0, from), value.slice(to)], caret: 'start' };
    case 'Tab':
      return { kind: 'shift', by: e.shiftKey ? -1 : 1 };
    case 'Backspace':
      return value === '' ? { kind: 'remove' } : null;
    case 'ArrowUp':
      return from === 0 || !wraps(field) ? { kind: 'go', by: -1 } : null;
    case 'ArrowDown':
      return from === value.length || !wraps(field) ? { kind: 'go', by: 1 } : null;
    default:
      return null;
  }
}

/** One line of the goal: its mark, which ticks it, and its text, edited in place. */
export function GoalLineRow({
  line,
  state,
  placeholder,
  field,
  onMove,
  children,
}: {
  line: GoalLine;
  state: GoalLineState;
  placeholder: string;
  field: (el: HTMLTextAreaElement | null) => void;
  onMove: (move: LineMove) => void;
  children?: ReactNode;
}): JSX.Element {
  const paste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const rows = e.clipboardData.getData('text/plain').trimEnd().split(/\r?\n/);
    if (rows.length < 2) return;
    e.preventDefault();
    const { value, selectionStart, selectionEnd } = e.currentTarget;
    rows[0] = value.slice(0, selectionStart) + rows[0]!;
    rows[rows.length - 1] += value.slice(selectionEnd);
    onMove({ kind: 'split', pieces: rows, caret: 'end' });
  };
  return (
    <li
      className="goal-item"
      data-testid="goal-line"
      data-state={state}
      data-depth={line.depth}
      style={{ '--depth': line.depth } as CSSProperties}
    >
      <div className="goal-item-row">
        <button
          type="button"
          className="goal-mark"
          tabIndex={-1}
          aria-label={STATE_LABEL[state]}
          title={STATE_LABEL[state]}
          onClick={() => onMove({ kind: 'tick', done: state !== 'done' })}
        >
          {state === 'done' ? <Check size={11} strokeWidth={3} aria-hidden /> : null}
        </button>
        <textarea
          ref={field}
          className="goal-text"
          data-testid="goal-text"
          aria-label={line.depth === 0 ? 'Step' : 'Sub-step'}
          placeholder={placeholder}
          value={line.text}
          rows={1}
          spellCheck={false}
          onChange={(e) => onMove({ kind: 'text', text: e.target.value })}
          onPaste={paste}
          onKeyDown={(e) => {
            const move = keyMove(e);
            if (move === null) return;
            e.preventDefault();
            onMove(move);
          }}
        />
      </div>
      {children}
    </li>
  );
}
