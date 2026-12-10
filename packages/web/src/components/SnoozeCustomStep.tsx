// "Pick a time…": the date and time picker and the one button that snoozes to it.

import { useState, type JSX } from 'react';
import { Clock } from 'lucide-react';
import { errorCopy, formatWakeAt } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { DateTimeField } from './DateTimeField.js';

/** An hour out, rounded up to the next quarter hour, as the picker's local wall-clock string. */
function suggestedTime(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function SnoozeCustomStep({ onSnooze }: { onSnooze: (until: number) => void }): JSX.Element {
  const [value, setValue] = useState(suggestedTime);
  const at = value === '' ? NaN : new Date(value).getTime();
  const valid = !Number.isNaN(at);

  function submit(): void {
    if (at <= Date.now()) useUiStore.getState().pushError(errorCopy.title('timeInPast'));
    else onSnooze(at);
  }

  return (
    <div className="snooze-step">
      <DateTimeField
        inline
        label="Snooze until"
        value={value}
        onChange={setValue}
        testId="snooze-sheet-custom-input"
      />
      <div className="snooze-foot">
        <button
          type="button"
          className="snooze-primary"
          data-testid="snooze-sheet-custom-submit"
          disabled={!valid}
          onClick={submit}
        >
          <Clock size={15} aria-hidden />
          {valid ? `Snooze until ${formatWakeAt(at)}` : 'Snooze'}
        </button>
      </div>
    </div>
  );
}
