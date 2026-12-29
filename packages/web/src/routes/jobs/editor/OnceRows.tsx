// What a one-off asks for under "Runs when": a date and time, or how often to ask its check.

import type { JSX } from 'react';
import { checkEveryText, onceTime, setCheckEvery, setOnceDate, setOnceTime } from '@patch/client';
import { Row, type SectionProps } from './Field.js';

/** "Date": the day and the clock time a one-off runs at. */
export function DateRow({ draft, update, problems, ctx }: SectionProps): JSX.Element {
  const at = onceTime(draft, ctx) ?? { date: '', time: '' };
  return (
    <Row label="Date" field="when" error={problems.when} labelFor="job-once-date">
      <div className="jf-pair">
        <input
          id="job-once-date"
          type="date"
          className="jf-input jf-date"
          value={at.date}
          data-testid="job-once-date"
          onChange={(e) => update((d) => setOnceDate(d, e.target.value, ctx))}
        />
        <input
          type="time"
          className="jf-input jf-time"
          value={at.time}
          aria-label="Time"
          data-testid="job-once-at"
          onChange={(e) => update((d) => setOnceTime(d, e.target.value, ctx))}
        />
      </div>
    </Row>
  );
}

/** "Check every N minutes", for a one-off that runs when its check passes. */
export function CheckEveryRow({ draft, update, problems, ctx }: SectionProps): JSX.Element {
  return (
    <Row label="Check every" field="every" error={problems.every} labelFor="job-check-every">
      <div className="jf-pair jf-pair-center">
        <input
          id="job-check-every"
          type="text"
          inputMode="numeric"
          className="jf-input jf-num"
          value={checkEveryText(draft)}
          data-testid="job-check-every"
          onChange={(e) => update((d) => setCheckEvery(d, e.target.value, ctx))}
        />
        <span className="jf-unit">minutes</span>
      </div>
    </Row>
  );
}
