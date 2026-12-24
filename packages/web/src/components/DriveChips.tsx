// The two chips that move control between the agent and the person, for the browser view and the
// screen bar alike (design/screen-takeover): Take over while the agent has it, Hand back while the person does.

import type { JSX } from 'react';
import { Hand, Play } from 'lucide-react';

export function TakeOverChip({
  testId,
  onClick,
}: {
  testId: string;
  onClick: () => void;
}): JSX.Element {
  return (
    <button type="button" className="chip" data-testid={testId} onClick={onClick}>
      <Hand size={14} aria-hidden /> Take over
    </button>
  );
}

export function HandBackChip({
  testId,
  onClick,
}: {
  testId: string;
  onClick: () => void;
}): JSX.Element {
  return (
    <button type="button" className="chip selected" data-testid={testId} onClick={onClick}>
      <Play size={13} aria-hidden /> Hand back
    </button>
  );
}
