import { useState, type JSX } from 'react';
import { describeRecurrence } from '@patch/wire';
import { api } from '../../api/rest.js';
import { isPlainEnter } from '../../lib/submitChord.js';
import { defaultHostId, usePresenceStore } from '../../stores/presenceStore.js';
import { describeApiError } from './describeApiError.js';
import type { FormState, SectionProps } from './jobForm.js';
import {
  RECURRENCE_MONTHS,
  RECURRENCE_NTH_OPTIONS,
  RECURRENCE_WEEKDAYS,
  setRecurrenceFrequency,
  toggleRecurrenceMonth,
  toggleRecurrenceWeekday,
  withRecurrenceRule,
} from './recurrenceForm.js';

interface RecurrenceProps extends SectionProps {
  zoneOptions: string[];
  /** The raw RRULE box is open: the editor opens it for a loaded rule the builder cannot show. */
  showRawRecurrence: boolean;
  setShowRawRecurrence: (open: boolean) => void;
}

export function RecurrenceFields({
  form,
  setForm,
  zoneOptions,
  showRawRecurrence,
  setShowRawRecurrence,
}: RecurrenceProps): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const [recurrenceNlTranslating, setRecurrenceNlTranslating] = useState(false);
  const [recurrenceNlError, setRecurrenceNlError] = useState<string | null>(null);
  const [recurrenceNlConfirmed, setRecurrenceNlConfirmed] = useState<string | null>(null);
  const recurrencePreview = describeRecurrence(form.recurrenceRule);

  /**
   * Translate the free-text recurrence on explicit action only (button / Enter),
   * never per keystroke. The server has already validated the rule it returns.
   */
  async function handleTranslateRecurrence(): Promise<void> {
    const phrase = form.recurrenceNlText.trim();
    if (!phrase) return;
    const hostId = form.spawnHostId || defaultHostId(hosts);
    if (!hostId) {
      setRecurrenceNlError('No host is available to run the translation on yet.');
      return;
    }
    setRecurrenceNlTranslating(true);
    setRecurrenceNlError(null);
    setRecurrenceNlConfirmed(null);
    try {
      const result = await api.translateRecurrenceRule(hostId, phrase);
      setForm((f) => ({ ...f, recurrenceRule: result.rrule }));
      setRecurrenceNlConfirmed(result.description);
      setShowRawRecurrence(true);
    } catch (err) {
      setRecurrenceNlError(describeApiError(err));
    } finally {
      setRecurrenceNlTranslating(false);
    }
  }

  return (
    <>
      <label>
        Frequency
        <select
          value={form.recurrenceFrequency}
          data-testid="job-recurrence-frequency"
          onChange={(e) => {
            const next = e.target.value;
            setForm((f) => setRecurrenceFrequency(f, next as FormState['recurrenceFrequency']));
          }}
        >
          <option value="WEEKLY">Weekly</option>
          <option value="MONTHLY">Monthly</option>
          <option value="YEARLY">Yearly</option>
        </select>
      </label>
      {/* A plain <div>, not <label> — wrapping a <label> around several
                  buttons makes the browser implicitly associate its whole text
                  with the FIRST one (real HTML label semantics: one label,
                  one control), which corrupts every chip's accessible name. */}
      <div className="field-group">
        <span>{form.recurrenceFrequency === 'WEEKLY' ? 'Days' : 'Day'}</span>
        <div className="chip-row" data-testid="job-recurrence-weekdays">
          {RECURRENCE_WEEKDAYS.map((d) => (
            <button
              key={d.code}
              type="button"
              aria-pressed={form.recurrenceWeekdays.includes(d.code)}
              onClick={() => setForm((f) => toggleRecurrenceWeekday(f, d.code))}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>
      {form.recurrenceFrequency !== 'WEEKLY' ? (
        <label>
          Occurrence
          <select
            value={form.recurrenceNth}
            data-testid="job-recurrence-nth"
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) =>
                withRecurrenceRule(f, {
                  recurrenceNth: next as FormState['recurrenceNth'],
                }),
              );
            }}
          >
            {RECURRENCE_NTH_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {form.recurrenceFrequency !== 'WEEKLY' ? (
        <div className="field-group">
          <span>
            Months{' '}
            <span className="form-group-opt">
              ·{' '}
              {form.recurrenceFrequency === 'YEARLY'
                ? 'required'
                : 'optional — every month if none picked'}
            </span>
          </span>
          <div className="chip-row" data-testid="job-recurrence-months">
            {RECURRENCE_MONTHS.map((m) => (
              <button
                key={m.n}
                type="button"
                aria-pressed={form.recurrenceMonths.includes(m.n)}
                onClick={() => setForm((f) => toggleRecurrenceMonth(f, m.n))}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <label>
        Time
        <input
          type="time"
          value={form.recurrenceTimeHHMM}
          data-testid="job-recurrence-time"
          onChange={(e) => {
            const next = e.target.value;
            setForm((f) => withRecurrenceRule(f, { recurrenceTimeHHMM: next }));
          }}
        />
      </label>
      {/* The zone the RRULE is evaluated in — required, unlike cron's
                  optional one (spec/08 § Recurrence). Reuses cron's own
                  timezone list. */}
      <label>
        Timezone
        <select
          value={form.recurrenceTimezone}
          data-testid="job-recurrence-timezone"
          onChange={(e) => {
            const next = e.target.value;
            setForm((f) => ({ ...f, recurrenceTimezone: next }));
          }}
        >
          {zoneOptions.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      </label>
      <div className="recurrence-computed" data-testid="job-recurrence-computed">
        {recurrencePreview ? (
          <span>
            Runs <strong>{recurrencePreview}</strong> ·{' '}
            <code data-testid="job-recurrence-value">{form.recurrenceRule}</code>
          </span>
        ) : (
          <span className="cron-warn">
            Raw RRULE — couldn’t phrase this one in English:{' '}
            <code data-testid="job-recurrence-value">{form.recurrenceRule}</code>
          </span>
        )}
        <button
          type="button"
          className="link-btn"
          data-testid="job-recurrence-edit-toggle"
          onClick={() => setShowRawRecurrence(!showRawRecurrence)}
        >
          {showRawRecurrence ? 'hide RRULE' : 'edit RRULE directly'}
        </button>
      </div>
      {showRawRecurrence ? (
        <label>
          RRULE
          <input
            value={form.recurrenceRule}
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) => ({ ...f, recurrenceRule: next }));
            }}
            data-testid="job-recurrence-rule"
          />
        </label>
      ) : null}
      {/* Third, additive way to set the schedule (spec/08 § Recurrence):
                  translate free text via the host's one-shot Claude call.
                  Fires only on explicit action (button / Enter), never on
                  keystroke. The result always drives the SAME live preview
                  above via recurrenceRule, so what Tom confirms is exactly
                  what gets saved. */}
      <label>
        Or describe it in words
        <div className="recurrence-nl-row">
          <input
            value={form.recurrenceNlText}
            placeholder="e.g. every 3rd Sunday between May and August"
            data-testid="job-recurrence-nl"
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) => ({ ...f, recurrenceNlText: next }));
            }}
            onKeyDown={(e) => {
              if (isPlainEnter(e)) {
                e.preventDefault();
                void handleTranslateRecurrence();
              }
            }}
          />
          <button
            type="button"
            className="link-btn"
            data-testid="job-recurrence-translate"
            disabled={recurrenceNlTranslating || form.recurrenceNlText.trim() === ''}
            onClick={() => void handleTranslateRecurrence()}
          >
            {recurrenceNlTranslating ? 'Translating…' : 'Translate'}
          </button>
        </div>
      </label>
      {recurrenceNlError ? (
        <div className="recurrence-nl-error" data-testid="job-recurrence-nl-error">
          {recurrenceNlError}
        </div>
      ) : null}
      {recurrenceNlConfirmed && !recurrenceNlError ? (
        <div className="recurrence-nl-confirm" data-testid="job-recurrence-nl-confirm">
          → {recurrenceNlConfirmed}
        </div>
      ) : null}
    </>
  );
}
