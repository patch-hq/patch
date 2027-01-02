import { type JSX } from 'react';
import { Check } from 'lucide-react';
import { count, formatGoalDuration, goalOrdinal, type SystemLineOf } from '@patch/wire';
import { describeLine, type LineFormat } from '@patch/wire/rows';
import { openRef } from '../../lib/open.js';

type GoalLineProps = { line: SystemLineOf<'goal'>; chatId: string; format: LineFormat };

/** A finished step, or the whole goal once the last one is: one card either way. */
function Complete({ line }: { line: SystemLineOf<'goal'> }): JSX.Element {
  const { last } = line;
  return (
    <div
      className={`goal-event${last ? ' all' : ''}`}
      data-testid={last ? 'goal-all-complete' : 'goal-complete'}
    >
      <div className="goal-event-head">
        <span className="goal-tick">
          <Check size={14} aria-hidden />
        </span>
        {last ? 'Goal complete' : `${goalOrdinal(line)} done`}
      </div>
      <div className="goal-event-sub">
        {last
          ? `${count(last.goals, 'step', 'steps')}, ${formatGoalDuration(last.elapsedMs)}`
          : line.title}
      </div>
    </div>
  );
}

export function GoalLine({ line, format }: GoalLineProps): JSX.Element {
  if (line.kind === 'started') {
    return (
      <div className="goal-start" data-testid="goal-start">
        <span className="goal-start-n">{goalOrdinal(line)}</span>
        <span>{line.title}</span>
      </div>
    );
  }
  if (line.kind === 'met') return <Complete line={line} />;
  const view = describeLine(line, format);
  const text = view.body && 'text' in view.body ? view.body.text : '';
  return (
    <div className="goal-check-line" data-testid="goal-check" data-verdict={line.verdict}>
      <span className={`goal-lab${view.tone === 'bad' ? ' bad' : ''}`}>{view.label}</span>
      <span>{text}</span>
      {line.judgeChatId && line.verdict === 'not_complete' ? (
        <button
          type="button"
          className="goal-open"
          data-testid="goal-judge-open"
          onClick={() => openRef({ kind: 'chat', chatId: line.judgeChatId! })}
        >
          View review
        </button>
      ) : null}
    </div>
  );
}
