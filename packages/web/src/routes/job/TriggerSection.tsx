import { useState, type JSX } from 'react';
import type { JobTrigger, WebhookScheme } from '@patch/wire/jobs';
import { describeCron, parseNaturalSchedule } from '../../lib/naturalCron.js';
import { BearerHelper } from './BearerHelper.js';
import { scheduleUnparsed as isUnparsed, type SectionProps } from './jobForm.js';
import { RecurrenceFields } from './RecurrenceFields.js';

interface TriggerProps extends SectionProps {
  jobId: string | undefined;
  zoneOptions: string[];
  /** The raw RRULE box is open: set by the editor when a loaded rule is not one the builder can show. */
  showRawRecurrence: boolean;
  setShowRawRecurrence: (open: boolean) => void;
}

export function TriggerSection({
  form,
  setForm,
  jobId,
  zoneOptions,
  showRawRecurrence,
  setShowRawRecurrence,
}: TriggerProps): JSX.Element {
  const [showRawCron, setShowRawCron] = useState(false);
  const scheduleUnparsed = isUnparsed(form);
  const cronPreview = describeCron(form.cronExpression);

  return (
    <section className="form-group" data-testid="group-trigger">
      <h2 className="form-group-title">Trigger</h2>
      <label>
        Trigger type
        <select
          value={form.triggerType}
          onChange={(e) => {
            const next = e.target.value;
            setForm((f) => ({ ...f, triggerType: next as JobTrigger['type'] }));
          }}
          data-testid="job-trigger-type"
        >
          <option value="cron">Cron</option>
          <option value="recurrence">Recurrence</option>
          <option value="webhook">Incoming request</option>
          <option value="follows">After another job</option>
          <option value="tap">Another job's webhook</option>
        </select>
      </label>

      {form.triggerType === 'tap' ? (
        <label>
          Tapped webhook job id
          <input
            value={form.tapJobId}
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) => ({ ...f, tapJobId: next }));
            }}
            data-testid="job-tap-id"
          />
        </label>
      ) : null}

      {form.triggerType === 'follows' ? (
        <>
          <label>
            Followed job id
            <input
              value={form.followsJobId}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, followsJobId: next }));
              }}
              data-testid="job-follows-id"
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.followsAny}
              onChange={(e) => {
                const on = e.target.checked;
                setForm((f) => ({ ...f, followsAny: on }));
              }}
              data-testid="job-follows-any"
            />
            Also after failures
          </label>
        </>
      ) : null}

      {form.triggerType === 'cron' ? (
        <>
          <label>
            Schedule
            <input
              value={form.scheduleText}
              placeholder="e.g. every weekday at 9am"
              data-testid="job-schedule-nl"
              onChange={(e) => {
                const scheduleText = e.target.value;
                const cron = parseNaturalSchedule(scheduleText);
                setForm((f) => ({
                  ...f,
                  scheduleText,
                  ...(cron ? { cronExpression: cron } : {}),
                }));
              }}
            />
          </label>
          {/* The zone the expression is evaluated in. The expression is
                  stored exactly as typed — nothing is rewritten into UTC — so
                  a DST change moves the fire time with the user, not past it. */}
          <label>
            Timezone
            <select
              value={form.cronTimezone}
              data-testid="job-cron-timezone"
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, cronTimezone: next }));
              }}
            >
              {zoneOptions.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </label>
          {/* One schedule field. The computed cron is shown read-only
                  beneath (not a second editable input). Raw cron is available
                  behind an "edit directly" toggle for phrases the parser can't
                  express, and is auto-revealed when the phrase doesn't parse. */}
          <div className="cron-computed" data-testid="job-cron-computed">
            {scheduleUnparsed ? (
              <span className="cron-warn">
                Couldn’t read “{form.scheduleText.trim()}”. Set the cron directly below.
              </span>
            ) : (
              <span>
                Runs <strong>{cronPreview || form.cronExpression}</strong> ·{' '}
                <code data-testid="job-cron-value">{form.cronExpression}</code> ·{' '}
                <span data-testid="job-cron-timezone-value">{form.cronTimezone}</span>
              </span>
            )}
            <button
              type="button"
              className="link-btn"
              data-testid="job-cron-edit-toggle"
              onClick={() => setShowRawCron((v) => !v)}
            >
              {showRawCron ? 'hide cron' : 'edit cron directly'}
            </button>
          </div>
          {showRawCron || scheduleUnparsed ? (
            <label>
              Cron expression
              <input
                value={form.cronExpression}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, cronExpression: next }));
                }}
                data-testid="job-cron"
              />
            </label>
          ) : null}
        </>
      ) : null}
      {form.triggerType === 'recurrence' ? (
        <RecurrenceFields
          form={form}
          setForm={setForm}
          zoneOptions={zoneOptions}
          showRawRecurrence={showRawRecurrence}
          setShowRawRecurrence={setShowRawRecurrence}
        />
      ) : null}
      {form.triggerType === 'webhook' ? (
        <>
          <label>
            Scheme
            <select
              data-testid="job-webhook-scheme"
              value={form.webhookScheme}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, webhookScheme: next as WebhookScheme }));
              }}
            >
              <option value="none">none</option>
              <option value="bearer">bearer</option>
              <option value="hmac-sha256">hmac-sha256</option>
              <option value="github">github</option>
              <option value="stripe">stripe</option>
              <option value="todoist">todoist</option>
            </select>
          </label>
          <label>
            Secret
            <input
              data-testid="job-webhook-secret"
              value={form.webhookSecret}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, webhookSecret: next }));
              }}
            />
          </label>
          {form.webhookScheme === 'bearer' ? (
            <BearerHelper
              secret={form.webhookSecret}
              jobId={jobId}
              onGenerate={(v) => setForm((f) => ({ ...f, webhookSecret: v }))}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
