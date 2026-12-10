// One `chat.goal_event` row (spec/04 § Goals): a goal starting, being checked, met
// or ruled impossible. Quiet and folded; opened it shows what the agent was told,
// the question the judge put and the answer, or why a goal cannot be done.

import type { JSX } from 'react';
import { Target } from 'lucide-react';
import { goalEventSummary, type ChatGoalEvent } from '@patch/wire';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';

function detail(e: ChatGoalEvent): JSX.Element {
  if (e.kind === 'started') return <code>{e.told ?? e.title}</code>;
  if (e.kind === 'impossible') return <code>{e.reason ?? e.title}</code>;
  return (
    <>
      <div>{e.title}</div>
      {e.ask && (
        <>
          <div data-testid="goal-event-question">Asked: {e.ask.question}</div>
          <div data-testid="goal-event-answer">Answer: {e.ask.answer ?? 'not yet'}</div>
        </>
      )}
    </>
  );
}

export function GoalEventLine({ event }: { event: ChatGoalEvent }): JSX.Element {
  return (
    <ToolDisclosure
      testid="goal-event"
      variant={`trigger goal-${event.kind}`}
      badge={<Target size={14} className="goal-outcome-icon" aria-hidden />}
      summary={goalEventSummary(event)}
      detail={detail(event)}
    />
  );
}

/** The turn that tells the agent a goal has started: the row shows the text it was sent. */
export function GoalTurnLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const title = entry.goalTrigger?.reason ?? '';
  return (
    <ToolDisclosure
      testid="goal-event"
      variant="trigger goal-started"
      badge={<Target size={14} className="goal-outcome-icon" aria-hidden />}
      summary={title === '' ? 'Goal started' : `Goal started — ${title}`}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}
