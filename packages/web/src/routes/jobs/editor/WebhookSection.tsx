import { useState, type JSX } from 'react';
import type { JobTrigger, WebhookScheme } from '@patch/wire/jobs';
import { BearerHelper } from './BearerHelper.js';
import { Field, Segmented, type SectionProps } from './Field.js';
import {
  OTHER_SCHEMES,
  WEBHOOK_SOURCES,
  sourceOf,
  triggerForSource,
  type WebhookSource,
} from './webhookSources.js';

const SOURCE_OPTIONS = (Object.keys(WEBHOOK_SOURCES) as WebhookSource[]).map(
  (id) => [id, WEBHOOK_SOURCES[id].label] as const,
);

export function WebhookSection({
  draft,
  update,
  problems,
  jobs,
}: SectionProps & {
  jobs: ReadonlyArray<{ id: string; name: string; trigger: JobTrigger }>;
}): JSX.Element {
  const { trigger } = draft;
  // `Other` can pick bearer, which `sourceOf` reads as Home Assistant: the
  // choice on screen is its own state, seeded from the trigger.
  const [source, setSource] = useState(() => sourceOf(trigger));
  const [copied, setCopied] = useState(false);
  const webhooks = jobs.filter((j) => j.trigger.type === 'webhook' && j.id !== draft.base?.id);
  const url = draft.base ? `${window.location.origin}/api/webhooks/${draft.base.id}` : null;
  const setTrigger = (next: JobTrigger): void => update((d) => ({ ...d, trigger: next }));

  return (
    <>
      <Field label="Source" group>
        <Segmented
          label="Source"
          testid="job-webhook-source"
          value={source}
          options={SOURCE_OPTIONS}
          onChange={(next) => {
            setSource(next);
            setTrigger(triggerForSource(next, trigger));
          }}
        />
      </Field>
      {trigger.type === 'tap' ? (
        <Field label="Job" error={problems.webhook}>
          <select
            value={trigger.jobId}
            data-testid="job-tap-id"
            onChange={(e) => setTrigger({ type: 'tap', jobId: e.target.value })}
          >
            <option value="" disabled>
              Select a webhook job…
            </option>
            {webhooks.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {trigger.type === 'webhook' ? (
        <>
          {source === 'other' ? (
            <Field label="Verification">
              <select
                value={trigger.scheme}
                data-testid="job-webhook-scheme"
                onChange={(e) => {
                  const scheme = e.target.value as WebhookScheme;
                  const { secret, ...rest } = trigger;
                  setTrigger({
                    ...rest,
                    scheme,
                    ...(scheme !== 'none' && secret !== undefined ? { secret } : {}),
                  });
                }}
              >
                {OTHER_SCHEMES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {trigger.scheme !== 'none' ? (
            <Field label="Secret" error={problems.webhook}>
              <input
                value={trigger.secret ?? ''}
                data-testid="job-webhook-secret"
                onChange={(e) => {
                  const { secret: _drop, ...rest } = trigger;
                  setTrigger(e.target.value === '' ? rest : { ...rest, secret: e.target.value });
                }}
              />
            </Field>
          ) : null}
          {trigger.scheme === 'bearer' ? (
            <BearerHelper
              secret={trigger.secret ?? ''}
              jobId={draft.base?.id}
              onGenerate={(secret) => setTrigger({ ...trigger, secret })}
            />
          ) : null}
        </>
      ) : null}
      <Field label="Filter" error={problems.filter}>
        <input
          value={draft.filter}
          placeholder={'event_name = "item:added"'}
          data-testid="job-filter"
          onChange={(e) => update((d) => ({ ...d, filter: e.target.value }))}
        />
      </Field>
      {url ? (
        <Field label="Webhook URL">
          <div className="je-with-action">
            <input readOnly value={url} data-testid="job-webhook-url" />
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                void navigator.clipboard.writeText(url).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </Field>
      ) : null}
    </>
  );
}
