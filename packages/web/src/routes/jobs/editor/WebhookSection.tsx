import { useState, type JSX } from 'react';
import { WEBHOOK_PRESETS, type WebhookTrigger } from '@patch/wire/jobs';
import { ConditionRows } from './ConditionRows.js';
import { Field, type SectionProps } from './Field.js';
import { LastRequest } from './LastRequest.js';
import { VerificationFields } from './VerificationFields.js';
import {
  presetOf,
  randomSecret,
  senderOf,
  userChoosesSecret,
  withSecret,
  withSender,
} from './webhookCheck.js';
import { useWebhookLast } from './useWebhookLast.js';

/** The Webhook half of When: who sends it, the secret, where to send it, and which requests count. */
export function WebhookSection({
  draft,
  update,
  problems,
  trigger,
}: SectionProps & { trigger: WebhookTrigger }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const last = useWebhookLast(draft.base?.id);
  const preset = presetOf(trigger);
  const path = draft.base
    ? trigger.shared
      ? '/api/webhooks/shared'
      : `/api/webhooks/${draft.base.id}`
    : null;
  const url = path ? `${window.location.origin}${path}` : null;
  const setTrigger = (next: WebhookTrigger): void => update((d) => ({ ...d, trigger: next }));

  return (
    <>
      <Field label="Sent by">
        <select
          value={senderOf(trigger)}
          data-testid="job-webhook-source"
          onChange={(e) => setTrigger(withSender(trigger, e.target.value))}
        >
          <option value="">Any service</option>
          {WEBHOOK_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </Field>
      {trigger.check.type !== 'none' ? (
        <Field label="Secret" error={problems.webhook}>
          <div className={userChoosesSecret(trigger) ? 'je-with-action' : undefined}>
            <input
              value={trigger.secret ?? ''}
              data-testid="job-webhook-secret"
              onChange={(e) => setTrigger(withSecret(trigger, e.target.value))}
            />
            {userChoosesSecret(trigger) ? (
              <button
                type="button"
                className="btn btn-lg"
                data-testid="job-webhook-generate"
                onClick={() => setTrigger(withSecret(trigger, randomSecret()))}
              >
                Generate
              </button>
            ) : null}
          </div>
        </Field>
      ) : null}
      {url ? (
        <Field label="Webhook URL">
          <div className="je-with-action">
            <input readOnly value={url} data-testid="job-webhook-url" />
            <button
              type="button"
              className="btn btn-lg"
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
      <ConditionRows
        filter={draft.filter}
        error={problems.filter}
        onChange={(filter) => update((d) => ({ ...d, filter }))}
      />
      <VerificationFields trigger={trigger} setTrigger={setTrigger} />
      <LastRequest last={last} check={trigger.check} sender={preset?.label ?? 'the sender'} />
    </>
  );
}
