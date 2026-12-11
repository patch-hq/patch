import type { JSX } from 'react';
import { DateTimeField } from '../../../components/DateTimeField.js';
import { Toggle } from '../../../components/Toggle.js';
import { isoToLocalInputValue, localInputValueToIso } from '../../../lib/jobDateRangeFilter.js';
import { usePreferencesStore } from '../../../stores/preferencesStore.js';
import { Field, NumberField, type SectionProps } from './Field.js';
import { timeZoneOptions } from './pickers.js';
import { QueueingField } from './QueueingField.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

function ActiveHours({ draft, update, problems }: SectionProps): JSX.Element {
  const accountZone = usePreferencesStore((s) => s.preferences.timezone);
  const { window } = draft;
  const set = (next: typeof window): void => update((d) => ({ ...d, window: next }));
  return (
    <>
      <Toggle
        checked={window !== null}
        label="Active hours"
        testid="job-window-on"
        onChange={(on) =>
          set(on ? { start: '09:00', end: '17:00', timezone: accountZone || 'UTC' } : null)
        }
      />
      {window ? (
        <>
          <div className="je-row">
            <Field label="From" error={problems.window}>
              <input
                type="time"
                value={window.start}
                data-testid="job-window-start"
                onChange={(e) => set({ ...window, start: e.target.value })}
              />
            </Field>
            <Field label="Until">
              <input
                type="time"
                value={window.end}
                data-testid="job-window-end"
                onChange={(e) => set({ ...window, end: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Days" group>
            <div className="je-chips" data-testid="job-window-days">
              {DAYS.map((name, i) => {
                const day = i + 1;
                const on = window.days?.includes(day) ?? false;
                return (
                  <button
                    key={day}
                    type="button"
                    className={on ? 'chip chip-lg selected' : 'chip chip-lg'}
                    aria-pressed={on}
                    data-testid={`job-window-day-${day}`}
                    onClick={() => {
                      const days = (window.days ?? []).filter((d) => d !== day);
                      if (!on) days.push(day);
                      const { days: _drop, ...rest } = window;
                      set(days.length === 0 ? rest : { ...rest, days: days.sort() });
                    }}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label="Time zone">
            <select
              value={window.timezone}
              data-testid="job-window-timezone"
              onChange={(e) => set({ ...window, timezone: e.target.value })}
            >
              {timeZoneOptions().map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </Field>
        </>
      ) : null}
    </>
  );
}

export function MoreLimits(props: SectionProps): JSX.Element {
  const { draft, update, problems } = props;
  const { dates } = draft;
  const setDate = (key: 'start' | 'stop', value: string): void =>
    update((d) => ({ ...d, dates: { ...d.dates, [key]: localInputValueToIso(value) } }));
  return (
    <div className="je-sub" data-testid="more-limits">
      <h3>Limits</h3>
      <div className="je-row">
        <DateTimeField
          label="Start date"
          value={isoToLocalInputValue(dates.start)}
          onChange={(v) => setDate('start', v)}
          testId="job-date-start"
        />
        <DateTimeField
          label="End date"
          value={isoToLocalInputValue(dates.stop)}
          onChange={(v) => setDate('stop', v)}
          testId="job-date-stop"
        />
      </div>
      {problems.dates ? <span className="je-error">{problems.dates}</span> : null}
      <ActiveHours {...props} />
      <NumberField
        label="Concurrency limit"
        value={draft.concurrency}
        testid="job-concurrency"
        onChange={(n) => update((d) => ({ ...d, concurrency: n }))}
        error={problems.concurrency}
      />
      <NumberField
        label="Timeout (min)"
        value={draft.timeoutMinutes}
        placeholder="240"
        testid="job-timeout-minutes"
        onChange={(n) => update((d) => ({ ...d, timeoutMinutes: n }))}
        error={problems.timeout}
      />
      <QueueingField {...props} />
      <Toggle
        checked={draft.oneOff}
        label="One-off"
        testid="job-one-off"
        onChange={(on) => update((d) => ({ ...d, oneOff: on }))}
      />
      {draft.trigger.type === 'cron' || draft.wakeHost ? (
        <>
          <Toggle
            checked={draft.wakeHost}
            label="Wake host"
            testid="job-wake-host"
            onChange={(on) => update((d) => ({ ...d, wakeHost: on }))}
          />
          {problems.wakeHost ? <span className="je-error">{problems.wakeHost}</span> : null}
        </>
      ) : null}
    </div>
  );
}
