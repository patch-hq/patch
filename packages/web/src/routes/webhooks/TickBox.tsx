import type { JSX } from 'react';
import { Check, Minus } from 'lucide-react';
import type { TickState } from './model.js';

/** A tick box that can also say "some": the state of a group against several ticked webhooks. */
export function TickBox({
  state,
  label,
  onToggle,
  testId,
}: {
  state: TickState;
  label: string;
  onToggle(): void;
  testId?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === 'some' ? 'mixed' : state === 'on'}
      aria-label={label}
      title={label}
      className={`wh-box ${state}`}
      data-testid={testId}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {state === 'on' ? <Check size={12} strokeWidth={3} aria-hidden /> : null}
      {state === 'some' ? <Minus size={12} strokeWidth={3} aria-hidden /> : null}
    </button>
  );
}
