// "Active time": the days, the hours, the first day and the last day a job may run in.

import type { JSX } from 'react';
import {
  WEEKDAYS,
  activeTime,
  setDays,
  setFirstDay,
  setHours,
  setHoursBetween,
  setLastDay,
  toggleWeekday,
} from '@patch/client';
import { Row, Segmented, SubHeading, type SectionProps } from './Field.js';

export function ActiveTimeRows({ draft, update, problems, ctx }: SectionProps): JSX.Element {
  const a = activeTime(draft, ctx.zone);
  return (
    <>
      <SubHeading>Active time</SubHeading>
      <Row label="Days" field="days" error={problems.days}>
        <Segmented
          label="Days"
          testid="job-days"
          value={a.days}
          options={[
            ['every', 'Every day'],
            ['some', 'Some days'],
          ]}
          onChange={(days) => update((d) => setDays(d, days, ctx.zone))}
        />
        {a.days === 'some' ? (
          <div className="jf-days" data-testid="job-window-days">
            {WEEKDAYS.map((w) => {
              const on = a.weekdays.includes(w.id);
              return (
                <button
                  key={w.id}
                  type="button"
                  className={on ? 'on' : undefined}
                  aria-pressed={on}
                  data-testid={`job-window-day-${w.id}`}
                  onClick={() => update((d) => toggleWeekday(d, w.id, ctx.zone))}
                >
                  {w.short}
                </button>
              );
            })}
          </div>
        ) : null}
      </Row>
      <Row label="Hours" field="hours" error={problems.window ?? problems.hours}>
        <Segmented
          label="Hours"
          testid="job-hours"
          value={a.hours}
          options={[
            ['all', 'All day'],
            ['between', 'Between'],
          ]}
          onChange={(hours) => update((d) => setHours(d, hours, ctx.zone))}
        />
        {a.hours === 'between' ? (
          <div className="jf-pair jf-pair-center jf-gap-top">
            <input
              type="time"
              className="jf-input jf-time"
              value={a.start}
              aria-label="From"
              data-testid="job-window-start"
              onChange={(e) => update((d) => setHoursBetween(d, e.target.value, a.end, ctx.zone))}
            />
            <span className="jf-unit">and</span>
            <input
              type="time"
              className="jf-input jf-time"
              value={a.end}
              aria-label="Until"
              data-testid="job-window-end"
              onChange={(e) => update((d) => setHoursBetween(d, a.start, e.target.value, ctx.zone))}
            />
          </div>
        ) : null}
      </Row>
      <Row label="First day" field="dates" labelFor="job-first-day">
        <input
          id="job-first-day"
          type="date"
          className="jf-input jf-date"
          value={a.firstDay}
          data-testid="job-date-start"
          onChange={(e) => update((d) => setFirstDay(d, e.target.value, ctx.zone))}
        />
      </Row>
      <Row label="Last day" field="dates-end" error={problems.dates} labelFor="job-last-day">
        <input
          id="job-last-day"
          type="date"
          className="jf-input jf-date"
          value={a.lastDay}
          data-testid="job-date-stop"
          onChange={(e) => update((d) => setLastDay(d, e.target.value, ctx.zone))}
        />
      </Row>
    </>
  );
}
