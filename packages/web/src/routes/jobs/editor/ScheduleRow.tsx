import { useState, type JSX } from 'react';
import {
  defaultHostId,
  scheduleBoxText,
  scheduleSummary,
  setScheduleText,
  usePresenceStore,
} from '@patch/client';
import { ApiError, api } from '../../../api/rest.js';
import { describeApiError } from './describeApiError.js';
import { Row, type SectionProps } from './Field.js';

/**
 * The schedule box: words ("every weekday at 9am") or a cron expression. Under it, the
 * limits in words, when the job next runs, and the zone when it is not the account's.
 * Words the local reader cannot place can be sent to the host to translate.
 */
export function ScheduleRow({ draft, update, problems, ctx }: SectionProps): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const text = draft.schedule.text;
  const lines = problems.schedule ? [] : scheduleSummary(draft, ctx).lines;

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
      update((d) => {
        const t = d.trigger;
        const timezone =
          t.type === 'cron' || t.type === 'recurrence' ? (t.timezone ?? 'UTC') : 'UTC';
        return { ...d, schedule: { text: '' }, trigger: { type: 'recurrence', rrule, timezone } };
      });
    } catch (err) {
      setTranslateError(err instanceof ApiError ? describeApiError(err) : (err as Error).message);
    } finally {
      setTranslating(false);
    }
  };

  return (
    <Row
      label="Schedule"
      field="schedule"
      error={problems.schedule ?? translateError ?? undefined}
      labelFor="job-schedule"
      under={
        lines.length > 0 ? (
          <div data-testid="job-schedule-preview">
            {lines.map((l) => (
              <div key={l}>{l}</div>
            ))}
          </div>
        ) : null
      }
    >
      <input
        id="job-schedule"
        className="jf-input"
        value={scheduleBoxText(draft)}
        placeholder="every weekday at 9am"
        data-testid="job-schedule-nl"
        onChange={(e) => {
          setTranslateError(null);
          update((d) => setScheduleText(d, e.target.value));
        }}
      />
      {problems.schedule && text.trim() !== '' ? (
        <button
          type="button"
          className="jf-link"
          data-testid="job-schedule-translate"
          disabled={translating}
          onClick={() => void translate()}
        >
          {translating ? 'Translating…' : 'Translate'}
        </button>
      ) : null}
    </Row>
  );
}
