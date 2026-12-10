// One `chat.goal_event` row (spec/04 § Goals): a goal starting, being checked, met
// or ruled impossible. Quiet and folded; opened it shows what the agent was told,
// the question the judge put and the answer, or why a goal cannot be done.

import React from 'react';
import { goalEventSummary, type ChatGoalEvent } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { QuietRow } from './SystemRows';

function detail(e: ChatGoalEvent): string {
  if (e.kind === 'started') return e.told ?? e.title;
  if (e.kind === 'impossible') return e.reason ?? e.title;
  return e.ask
    ? [e.title, `Asked: ${e.ask.question}`, `Answer: ${e.ask.answer ?? 'not yet'}`].join('\n')
    : e.title;
}

export function GoalEventLine({ event }: { event: ChatGoalEvent }): React.ReactElement {
  return (
    <QuietRow
      testID="goal-event"
      summary={goalEventSummary(event)}
      content={detail(event)}
      label="Goal"
    />
  );
}

/** The turn that tells the agent a goal has started: the row shows the text it was sent. */
export function GoalTurnLine({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  const title = entry.goalTrigger?.reason ?? '';
  return (
    <QuietRow
      testID="goal-event"
      summary={title === '' ? 'Goal started' : `Goal started — ${title}`}
      content={entry.content ?? ''}
      label="Goal"
    />
  );
}
