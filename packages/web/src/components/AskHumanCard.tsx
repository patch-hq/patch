// The card for a `patch_ask_human` call: the agent is blocked on something only
// the user can do, so the task is drawn in the transcript where it can be acted
// on — links are links, a device code is a one-tap copy — instead of sitting
// inside a collapsed tool row (spec/14 § Main chat panel — Action requests).

import type { JSX } from 'react';
import { Hand } from 'lucide-react';
import { ActionText } from './ActionText.js';

export function AskHumanCard({ task, why }: { task: string; why?: string }): JSX.Element {
  return (
    <div
      className="ask-human-card"
      data-testid="ask-human-card"
      role="group"
      aria-label="action needed"
    >
      <Hand size={14} aria-hidden className="ask-human-icon" />
      <div className="ask-human-body">
        <p className="ask-human-task" data-testid="ask-human-task">
          <ActionText text={task} />
        </p>
        {why ? (
          <p className="ask-human-why" data-testid="ask-human-why">
            <ActionText text={why} />
          </p>
        ) : null}
      </div>
    </div>
  );
}
