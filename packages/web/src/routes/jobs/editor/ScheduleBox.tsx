import { useState, type JSX } from 'react';
import { ApiError, api } from '../../../api/rest.js';
import { describeCron } from '../../../lib/naturalCron.js';
import { describeRecurrenceRule } from '../../../lib/jobDescribe.js';
import { defaultHostId, usePresenceStore } from '../../../stores/presenceStore.js';
import { deepEqual } from '../model/draft.js';
import { shortCron, triggerFromText } from '../model/schedule.js';
import { describeApiError } from './describeApiError.js';
import { Field, type SectionProps } from './Field.js';
import { timeZoneOptions } from './pickers.js';

type Scheduled = Extract<SectionProps['draft']['trigger'], { type: 'cron' | 'recurrence' }>;

const zoneOf = (t: Scheduled): string => t.timezone ?? 'UTC';
const city = (zone: string): string => (zone.split('/').pop() ?? zone).replaceAll('_', ' ');

/** What the box says before it is touched: the stored schedule in words. */
function describe(t: Scheduled): string {
  return t.type === 'cron' ? describeCron(t.expression) : describeRecurrenceRule(t.rrule);
}

function summary(t: Scheduled): string {
  const words = t.type === 'cron' ? (shortCron(t.expression) ?? describe(t)) : describe(t);
  return `${words} ${city(zoneOf(t))}`;
}

const nextLabel = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** The one schedule box: words in, cron out; words the local parser cannot read go to the AI translate. */
export function ScheduleBox({
  draft,
  update,
  problems,
  trigger,
}: SectionProps & { trigger: Scheduled }): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const [zoneOpen, setZoneOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const text = draft.schedule.text;
  const nextFireAt = (draft.base as { nextFireAt?: number } | null)?.nextFireAt;
  const next =
    typeof nextFireAt === 'number' && deepEqual(trigger, draft.base?.trigger) && text === ''
      ? nextFireAt
      : null;

  const type = (value: string): void => {
    setTranslateError(null);
    update((d) => {
      const parsed = triggerFromText(value, zoneOf(trigger));
      // A cleared box is a typed empty phrase, not an untouched one: '' would
      // put the stored schedule's words back under the cursor.
      return { ...d, schedule: { text: value === '' ? ' ' : value }, trigger: parsed ?? d.trigger };
    });
  };

  const setZone = (zone: string): void =>
    update((d) => {
      const t = d.trigger as Scheduled;
      const { timezone: _drop, ...rest } = t;
      return {
        ...d,
        trigger: (t.type === 'cron' && zone === 'UTC'
          ? rest
          : { ...rest, timezone: zone }) as Scheduled,
      };
    });

  const translate = async (): Promise<void> => {
    const hostId =
      draft.action.type === 'message' ? null : draft.action.hostId || defaultHostId(hosts);
    if (!hostId) {
      setTranslateError('No host is connected to translate on');
      return;
    }
    setTranslating(true);
    setTranslateError(null);
    try {
      const { rrule } = await api.translateRecurrenceRule(hostId, text.trim());
      update((d) => ({
        ...d,
        schedule: { text: '' },
        trigger: { type: 'recurrence', rrule, timezone: zoneOf(trigger) },
      }));
    } catch (err) {
      setTranslateError(err instanceof ApiError ? describeApiError(err) : (err as Error).message);
    } finally {
      setTranslating(false);
    }
  };

  const raw = trigger.type === 'cron' ? trigger.expression : trigger.rrule;
  return (
    <>
      <Field label="Schedule" error={problems.schedule}>
        <input
          value={text !== '' ? text : describe(trigger)}
          placeholder="every weekday at 9am"
          data-testid="job-schedule-nl"
          onChange={(e) => type(e.target.value)}
        />
      </Field>
      {problems.schedule && text.trim() !== '' ? (
        <div className="je-hint">
          <button
            type="button"
            className="link-btn"
            data-testid="job-schedule-translate"
            disabled={translating}
            onClick={() => void translate()}
          >
            {translating ? 'Translating…' : 'Translate'}
          </button>
          {translateError ? <span className="je-error">{translateError}</span> : null}
        </div>
      ) : (
        <>
          <div className="je-hint je-preview" data-testid="job-schedule-preview">
            <span>{summary(trigger)}</span>
            {next !== null ? <span>Next {nextLabel(next)}</span> : null}
          </div>
          <div className="je-hint je-links">
            <button type="button" className="link-btn" onClick={() => setZoneOpen((v) => !v)}>
              Time zone
            </button>
            <button
              type="button"
              className="link-btn"
              data-testid="job-schedule-raw-toggle"
              onClick={() => setRawOpen((v) => !v)}
            >
              {trigger.type === 'cron' ? 'Cron' : 'RRULE'}
            </button>
          </div>
        </>
      )}
      {zoneOpen ? (
        <Field label="Time zone">
          <select
            value={zoneOf(trigger)}
            data-testid="job-cron-timezone"
            onChange={(e) => setZone(e.target.value)}
          >
            {timeZoneOptions().map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {rawOpen ? (
        <Field label={trigger.type === 'cron' ? 'Cron expression' : 'RRULE'}>
          <input
            value={raw}
            data-testid="job-schedule-raw"
            onChange={(e) =>
              update((d) => ({
                ...d,
                schedule: { text: '' },
                trigger:
                  trigger.type === 'cron'
                    ? { ...trigger, expression: e.target.value }
                    : { ...trigger, rrule: e.target.value },
              }))
            }
          />
        </Field>
      ) : null}
    </>
  );
}
