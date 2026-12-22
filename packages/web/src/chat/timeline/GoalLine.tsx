import { useState, type JSX } from 'react';
import { Check } from 'lucide-react';
import { formatGoalDuration, goalOrdinal, type SystemLineOf } from '@patch/wire';
import { describeLine, type LineFormat } from '@patch/wire/rows';
import { JudgeTranscript } from '../../components/goal/JudgeTranscript.js';

type GoalLineProps = { line: SystemLineOf<'goal'>; chatId: string; format: LineFormat };

function Complete({ line, all }: { line: SystemLineOf<'goal'>; all: boolean }): JSX.Element {
  const last = line.last;
  return (
    <div
      className={`goal-event${all ? ' all' : ''}`}
      data-testid={all ? 'goal-all-complete' : 'goal-complete'}
    >
      <div className="goal-event-head">
        <span className="goal-tick">
          <Check size={14} aria-hidden />
        </span>
        {all ? 'All goals complete' : `${goalOrdinal(line)} complete`}
      </div>
      {all && last ? (
        <div className="goal-event-sub">{`${last.goals} ${last.goals === 1 ? 'goal' : 'goals'} · ${formatGoalDuration(last.elapsedMs)}`}</div>
      ) : (
        <>
          <div className="goal-event-sub">{line.title}</div>
          {line.items?.length ? (
            <ul>
              {line.items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </div>
  );
}

export function GoalLine({ line, chatId, format }: GoalLineProps): JSX.Element {
  if (line.kind === 'started') {
    return (
      <div className="goal-start" data-testid="goal-start">
        <span className="goal-start-n">{goalOrdinal(line)}</span>
        <span>{line.title}</span>
      </div>
    );
  }
  if (line.kind === 'met') {
    return (
      <>
        <Complete line={line} all={false} />
        {line.last ? <Complete line={line} all /> : null}
      </>
    );
  }
  const [open, setOpen] = useState(false);
  const view = describeLine(line, format);
  const text = view.body && 'text' in view.body ? view.body.text : '';
  return (
    <div className="goal-check-line" data-testid="goal-check" data-verdict={line.verdict}>
      <span className={`goal-lab${view.tone === 'bad' ? ' bad' : ''}`}>{view.label}</span>
      <span>{line.verdict === 'not_complete' ? <q>“{text}”</q> : text}</span>
      {line.judgeChatId ? (
        <button
          type="button"
          className="goal-open status-link"
          data-testid="goal-judge-open"
          onClick={() => setOpen(true)}
        >
          Open
        </button>
      ) : null}
      {open && line.judgeChatId ? (
        <JudgeTranscript
          chatId={chatId}
          judgeChatId={line.judgeChatId}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
