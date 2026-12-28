import type { JSX } from 'react';
import type { Queueing } from '@patch/wire/jobs';
import { Toggle } from '../../../components/Toggle.js';
import { Field, NumberField, type SectionProps } from './Field.js';
import { Select } from '../../../components/Select.js';

type Mode = Queueing['mode'] | 'none';

const MS_PER_MINUTE = 60_000;
const minutes = (ms: number | undefined): number | null =>
  ms === undefined ? null : ms / MS_PER_MINUTE;
const toMs = (min: number | null): number | undefined =>
  min === null ? undefined : Math.round(min * MS_PER_MINUTE);

/** Without these keys the wire means the default, so an emptied box removes its key. */
function without<T extends object>(q: T, key: keyof T, value: unknown): T {
  const next = { ...q } as Record<string, unknown>;
  if (value === undefined || value === '') delete next[key as string];
  else next[key as string] = value;
  return next as T;
}

/** What happens when a fire arrives while earlier ones are still running. */
export function QueueingField({ draft, update, problems }: SectionProps): JSX.Element {
  const q = draft.queueing;
  const set = (next: Queueing | null): void => update((d) => ({ ...d, queueing: next }));
  return (
    <>
      <Field label="Queueing" error={problems.queueing}>
        <Select
          value={q?.mode ?? 'none'}
          data-testid="job-queue-mode"
          onChange={(e) => {
            const mode = e.target.value as Mode;
            set(mode === 'none' ? null : ({ mode } as Queueing));
          }}
        >
          <option value="none">Default</option>
          <option value="parallel">Run every fire at once</option>
          <option value="queue">Queue</option>
          <option value="append">Append to one chat</option>
        </Select>
      </Field>
      {q?.mode === 'queue' ? (
        <div className="je-row">
          <NumberField
            label="Queue limit"
            value={q.concurrency}
            placeholder="1"
            testid="job-queue-limit"
            onChange={(n) => set(without(q, 'concurrency', n ?? undefined))}
          />
          <Field label="Queue per">
            <input
              value={q.key ?? ''}
              placeholder="{{payload.event_data.id}}"
              data-testid="job-queue-key"
              onChange={(e) => set(without(q, 'key', e.target.value))}
            />
          </Field>
        </div>
      ) : null}
      {q?.mode === 'append' ? (
        <>
          <div className="je-row">
            <NumberField
              label="New chat after idle (min)"
              value={minutes(q.idleTimeoutMs)}
              step="any"
              testid="job-append-idle"
              onChange={(n) => set(without(q, 'idleTimeoutMs', toMs(n)))}
            />
            <NumberField
              label="New chat after age (min)"
              value={minutes(q.resetAfterMs)}
              step="any"
              testid="job-append-reset-after"
              onChange={(n) => set(without(q, 'resetAfterMs', toMs(n)))}
            />
          </div>
          <NumberField
            label="New chat after fires"
            value={q.resetAfterMessages}
            testid="job-append-messages"
            onChange={(n) => set(without(q, 'resetAfterMessages', n ?? undefined))}
          />
          <Toggle
            checked={q.followActivity === true}
            label="Follow activity"
            testid="job-append-follow-activity"
            onChange={(on) => set(without(q, 'followActivity', on ? true : undefined))}
          />
        </>
      ) : null}
    </>
  );
}
