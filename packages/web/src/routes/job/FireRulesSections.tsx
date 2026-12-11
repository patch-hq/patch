import type { JSX } from 'react';
import { DateTimeField } from '../../components/DateTimeField.js';
import { Toggle } from '../../components/Toggle.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { ScriptCommandEditor } from './ScriptCommandEditor.js';
import type { SectionProps } from './jobForm.js';

export function DateRangeSection({ form, setForm }: SectionProps): JSX.Element {
  return (
    <section className="form-group" data-testid="group-date-range">
      <h2 className="form-group-title">
        Starts / stops <span className="form-group-opt">· optional</span>
      </h2>
      <DateTimeField
        label="Starts"
        value={form.dateStart}
        onChange={(v) => setForm((f) => ({ ...f, dateStart: v }))}
        testId="job-date-start"
      />
      <DateTimeField
        label="Stops"
        value={form.dateStop}
        onChange={(v) => setForm((f) => ({ ...f, dateStop: v }))}
        testId="job-date-stop"
      />
    </section>
  );
}

export function FilterSection({ form, setForm }: SectionProps): JSX.Element {
  return (
    <section className="form-group" data-testid="group-filter">
      <h2 className="form-group-title">
        Filter <span className="form-group-opt">· optional</span>
      </h2>
      <label>
        JSONata filter on the trigger payload
        <textarea
          value={form.filter}
          onChange={(e) => {
            const next = e.target.value;
            setForm((f) => ({ ...f, filter: next }));
          }}
          rows={3}
          data-testid="job-filter"
        />
      </label>
    </section>
  );
}

export function GateSection({
  form,
  setForm,
  loadedRevision,
}: SectionProps & { loadedRevision: number }): JSX.Element {
  return (
    <section className="form-group" data-testid="group-gate">
      <h2 className="form-group-title">
        Gate <span className="form-group-opt">· optional</span>
      </h2>
      <Toggle
        checked={form.gateOn}
        onChange={(on) =>
          setForm((f) => ({
            ...f,
            gateOn: on,
            // Seed the host and folder from the action, which is where the
            // work happens and so almost always where the question belongs.
            ...(on && f.gateHostId === '' ? { gateHostId: f.spawnHostId } : {}),
            ...(on && f.gateFolder === '' ? { gateFolder: f.spawnFolder } : {}),
          }))
        }
        label="Ask a command first, and only run the action if it says to"
        testid="job-gate-on"
      />
      {form.gateOn ? (
        <>
          <label>
            Host
            <input
              value={form.gateHostId}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, gateHostId: next }));
              }}
              data-testid="job-gate-daemon"
            />
          </label>
          <label>
            Folder
            <input
              value={form.gateFolder}
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, gateFolder: next }));
              }}
              data-testid="job-gate-folder"
            />
          </label>
          <ScriptCommandEditor
            value={form.gateCommand}
            onChange={(next) => setForm((f) => ({ ...f, gateCommand: next }))}
            reloadKey={loadedRevision}
            name="gate"
            heading="Gate command · run by `bash -lc` in the folder above"
            hint={
              <>
                <strong>exit 0</strong> runs the action. <strong>exit 1</strong> holds it — and must
                print why on stdout, which becomes the run’s headline. Any other exit, no reason, or
                a timeout is a fault, and says so loudly in Recent runs. What a passing gate printed
                reaches the action’s prompt as <code>{'{{gate.stdout}}'}</code> (its last line alone
                as <code>{'{{gate.verdict}}'}</code>), so what the gate found is not looked up
                twice.
              </>
            }
          />
          <label>
            Timeout (ms)
            <input
              value={form.gateTimeoutMs}
              placeholder="60000"
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => ({ ...f, gateTimeoutMs: next }));
              }}
              data-testid="job-gate-timeout"
            />
          </label>
        </>
      ) : null}
    </section>
  );
}

export function LimitsSections({
  form,
  setForm,
  zoneOptions,
}: SectionProps & { zoneOptions: string[] }): JSX.Element {
  return (
    <>
      <section className="form-group" data-testid="group-concurrency">
        <h2 className="form-group-title">
          Queueing <span className="form-group-opt">· optional</span>
        </h2>
        <label>
          When fires overlap
          <select
            value={form.queueMode}
            onChange={(e) => {
              const next = e.target.value as SectionProps['form']['queueMode'];
              setForm((f) => ({ ...f, queueMode: next }));
            }}
            data-testid="job-queue-mode"
          >
            <option value="parallel">Run every fire at once</option>
            <option value="queue">Queue — limit how many run at once</option>
            <option value="append">Append — deliver every fire into one chat</option>
          </select>
        </label>
        {form.queueMode === 'queue' ? (
          <>
            <label>
              Max fires running at once
              <input
                type="number"
                min={1}
                step={1}
                value={form.concurrency}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, concurrency: next }));
                }}
                placeholder="1"
                data-testid="job-concurrency"
              />
              <p className="field-hint">Further fires wait until a slot frees. Empty means 1.</p>
            </label>
            <label>
              Queue per subject
              <input
                value={form.queueKey}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, queueKey: next }));
                }}
                placeholder="{{payload.event_data.id}}"
                data-testid="job-queue-key"
              />
              <p className="field-hint">
                Optional. With a key the limit applies to each subject separately: two subjects run
                side by side, two fires for one subject run in turn.
              </p>
            </label>
          </>
        ) : null}
        {form.queueMode === 'append' ? (
          <>
            <p className="field-hint">
              Needs the “continue” action. A new chat starts when any limit below is reached; with
              none, the chat is never reset.
            </p>
            <label>
              Start a new chat after idle for (minutes)
              <input
                type="number"
                min={0}
                step="any"
                value={form.appendIdleMinutes}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, appendIdleMinutes: next }));
                }}
                data-testid="job-append-idle"
              />
            </label>
            <label>
              Start a new chat once it is this old (minutes)
              <input
                type="number"
                min={0}
                step="any"
                value={form.appendResetAfterMinutes}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, appendResetAfterMinutes: next }));
                }}
                data-testid="job-append-reset-after"
              />
            </label>
            <label>
              Start a new chat after this many fires
              <input
                type="number"
                min={1}
                step={1}
                value={form.appendResetAfterMessages}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, appendResetAfterMessages: next }));
                }}
                data-testid="job-append-messages"
              />
            </label>
            <Toggle
              checked={form.appendFollowActivity}
              onChange={(on) => setForm((f) => ({ ...f, appendFollowActivity: on }))}
              label="Follow the chat: append while it is working, start a new one once it has finished"
              testid="job-append-follow-activity"
            />
            {form.actionType !== 'continue' ? (
              <p className="error" data-testid="job-append-needs-continue">
                Append only works with the “continue” action.
              </p>
            ) : null}
          </>
        ) : null}
      </section>

      <section className="form-group" data-testid="group-timeout">
        <h2 className="form-group-title">
          Timeout <span className="form-group-opt">· optional</span>
        </h2>
        <label>
          Minutes before a fire is stopped
          <input
            type="number"
            min={1}
            step={1}
            value={form.timeoutMinutes}
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) => ({ ...f, timeoutMinutes: next }));
            }}
            placeholder="240"
            data-testid="job-timeout-minutes"
          />
          <p className="field-hint">Empty means 240 (4 hours).</p>
        </label>
      </section>

      <section className="form-group" data-testid="group-lifecycle">
        <h2 className="form-group-title">
          Lifecycle <span className="form-group-opt">· optional</span>
        </h2>
        <Toggle
          checked={form.oneOff}
          onChange={(on) => setForm((f) => ({ ...f, oneOff: on }))}
          label="One-off: disable the job after its first successful fire"
          testid="job-one-off"
        />
        {form.triggerType === 'cron' ? (
          <Toggle
            checked={form.wakeHost}
            onChange={(on) => setForm((f) => ({ ...f, wakeHost: on }))}
            label="Wake the host a minute before each fire (macOS on power only)"
            testid="job-wake-host"
          />
        ) : null}
      </section>

      <section className="form-group" data-testid="group-window">
        <h2 className="form-group-title">
          Run window <span className="form-group-opt">· optional</span>
        </h2>
        <Toggle
          checked={form.windowOn}
          onChange={(on) => setForm((f) => ({ ...f, windowOn: on }))}
          label="Only start fires between these hours; hold the rest until it opens"
          testid="job-window-on"
        />
        {form.windowOn ? (
          <>
            <label>
              From
              <input
                type="time"
                value={form.windowStart}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, windowStart: next }));
                }}
                data-testid="job-window-start"
              />
            </label>
            <label>
              Until
              <input
                type="time"
                value={form.windowEnd}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, windowEnd: next }));
                }}
                data-testid="job-window-end"
              />
            </label>
            <div role="group" aria-label="Days" data-testid="job-window-days">
              {(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const).map((name, i) => {
                const day = i + 1;
                return (
                  <label key={day}>
                    <input
                      type="checkbox"
                      checked={form.windowDays.includes(day)}
                      data-testid={`job-window-day-${day}`}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setForm((f) => ({
                          ...f,
                          windowDays: on
                            ? [...f.windowDays, day]
                            : f.windowDays.filter((d) => d !== day),
                        }));
                      }}
                    />
                    {name}
                  </label>
                );
              })}
            </div>
            <p className="field-hint">No days ticked means every day.</p>
            <label>
              Timezone
              <select
                value={form.windowTimezone}
                data-testid="job-window-timezone"
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((f) => ({ ...f, windowTimezone: next }));
                }}
              >
                {zoneOptions.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
      </section>
    </>
  );
}

/** The account's autonomy prompt, overridable for this job alone; open by itself when the job already overrides it. */
export function AdvancedSection({
  form,
  setForm,
  open,
  onToggle,
}: SectionProps & { open: boolean; onToggle: (open: boolean) => void }): JSX.Element {
  const accountAutonomyPrompt = usePreferencesStore((s) => s.preferences.jobAutonomyPrompt);
  return (
    <details
      className="form-group"
      data-testid="group-autonomy-prompt"
      open={open}
      onToggle={(e) => onToggle(e.currentTarget.open)}
    >
      <summary className="form-group-title" data-testid="job-advanced-toggle">
        Advanced
      </summary>
      <Toggle
        checked={form.autonomyPromptCustom}
        onChange={(on) =>
          setForm((f) => ({
            ...f,
            autonomyPromptCustom: on,
            // Starting an override from the account prompt (rather than
            // blank) makes this an EDIT of it — ticking back off and on
            // keeps whatever was typed, same as `gateCommand`.
            ...(on && f.autonomyPromptText === ''
              ? { autonomyPromptText: accountAutonomyPrompt }
              : {}),
          }))
        }
        label="Override autonomy prompt for this job"
        testid="job-autonomy-prompt-custom"
      />
      <textarea
        value={form.autonomyPromptCustom ? form.autonomyPromptText : accountAutonomyPrompt}
        onChange={(e) => {
          const next = e.target.value;
          setForm((f) => ({ ...f, autonomyPromptText: next }));
        }}
        disabled={!form.autonomyPromptCustom}
        data-testid="job-autonomy-prompt-text"
        rows={2}
      />
    </details>
  );
}
