import { useState, type JSX } from 'react';
import { WEBHOOK_PRESETS, webhookPreset } from '@patch/wire/jobs';
import { ConditionRows } from './ConditionRows.js';
import { Field, Row, type SectionProps } from './Field.js';
import { LastRequest } from './LastRequest.js';
import { VerificationFields } from './VerificationFields.js';
import { useAddresses } from './useAddresses.js';
import { OutsideAccessField } from '../../webhooks/OutsideAccessField.js';
import { serverOrigin } from '../../../lib/serverOrigin.js';
import {
  blankAddress,
  checkedWords,
  editableAddress,
  randomSecret,
  senderOf,
  type AddressDraft,
  userChoosesSecret,
  withSecret,
  withSender,
} from '@patch/client';
import { Select } from '../../../components/Select.js';

/** The value of the Address drop-down's first option, which makes an address for this job. */
const NEW_ADDRESS = '';

const jobsWord = (n: number): string => `${n} ${n === 1 ? 'job' : 'jobs'}`;

/**
 * The Webhook half of When: which address the job listens on (a new one, named
 * here, or one that exists), then which of its requests this job takes. An
 * address holds who sends to it, the secret, how a request is checked and its
 * URL; a change to it applies to every job on it.
 */
export function WebhookSection({ draft, update, problems, last }: SectionProps): JSX.Element {
  const { addresses, loaded } = useAddresses();
  const address = draft.trigger.type === 'webhook' ? (draft.trigger.address ?? '') : '';
  const chosen = addresses.find((a) => a.id === address);
  const editing = draft.address;
  const setAddress = (next: AddressDraft | null): void => update((d) => ({ ...d, address: next }));

  const choose = (id: string): void => {
    update((d) => ({
      ...d,
      trigger: {
        type: 'webhook',
        address: id,
        ...(d.trigger.type === 'webhook' && d.trigger.path !== undefined
          ? { path: d.trigger.path }
          : {}),
      },
      address: id === NEW_ADDRESS ? blankAddress() : null,
    }));
  };

  if (draft.trigger.type === 'webhook' && draft.trigger.group !== undefined) {
    return (
      <Row label="Sender">
        <div className="jf-static">Listens on a group of webhooks</div>
      </Row>
    );
  }

  return (
    <>
      <Field label="Sender" error={address === NEW_ADDRESS ? undefined : problems.address}>
        <Select
          value={address}
          data-testid="job-webhook-address"
          onChange={(e) => choose(e.target.value)}
        >
          <option value={NEW_ADDRESS}>New address</option>
          {addresses.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {jobsWord(a.jobCount)}
            </option>
          ))}
          {loaded && address !== NEW_ADDRESS && !chosen ? (
            <option value={address}>Unknown address</option>
          ) : null}
        </Select>
      </Field>
      {address === NEW_ADDRESS && editing ? (
        <>
          <Field label="Name this address" error={problems.address}>
            <input
              value={editing.name}
              placeholder="e.g. Todoist, or GitHub · patch"
              data-testid="job-address-name"
              onChange={(e) => setAddress({ ...editing, name: e.target.value })}
            />
          </Field>
          <AddressFields
            address={editing}
            setAddress={setAddress}
            url={null}
            problem={problems.webhook}
          />
        </>
      ) : chosen && editing ? (
        <>
          <Field label="Name" error={problems.address}>
            <input
              value={editing.name}
              data-testid="job-address-name"
              onChange={(e) => setAddress({ ...editing, name: e.target.value })}
            />
          </Field>
          <AddressFields
            address={editing}
            setAddress={setAddress}
            url={`${serverOrigin()}/api/webhooks/${chosen.id}`}
            problem={problems.webhook}
          />
          <Row label="Address">
            <p className="jf-note">
              Changes apply to {chosen.jobCount === 1 ? 'this job' : `all ${chosen.jobCount} jobs`}{' '}
              on this address, when you save.
              <button
                type="button"
                className="jf-link"
                data-testid="job-address-done"
                onClick={() => setAddress(null)}
              >
                Cancel
              </button>
            </p>
          </Row>
        </>
      ) : chosen ? (
        <Row label="Address">
          <p className="jf-note" data-testid="job-address-summary">
            <span>
              Sent by {webhookPreset(chosen.preset)?.label ?? 'any service'} ·{' '}
              {checkedWords(chosen.check)} ·{' '}
            </span>
            <button
              type="button"
              className="jf-link"
              data-testid="job-address-edit"
              onClick={() => setAddress(editableAddress(chosen))}
            >
              Edit address
            </button>
          </p>
        </Row>
      ) : null}
      {draft.base ? <OutsideAccessField jobId={draft.base.id} /> : null}
      <ConditionRows
        filter={draft.filter}
        error={problems.filter}
        onChange={(filter) => update((d) => ({ ...d, filter }))}
      />
      {chosen ? (
        <LastRequest
          last={last}
          check={chosen.check}
          sender={webhookPreset(chosen.preset)?.label ?? 'the sender'}
        />
      ) : null}
    </>
  );
}

/** Sent by, the secret, the URL and Verification: an address's own settings. */
function AddressFields({
  address,
  setAddress,
  url,
  problem,
}: {
  address: AddressDraft;
  setAddress(next: AddressDraft): void;
  /** Null for an address that does not exist yet. */
  url: string | null;
  problem: string | undefined;
}): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Field label="Sent by">
        <Select
          value={senderOf(address)}
          data-testid="job-webhook-source"
          onChange={(e) => setAddress(withSender(address, e.target.value))}
        >
          <option value="">Any service</option>
          {WEBHOOK_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
      </Field>
      {address.check.type !== 'none' ? (
        <Field label="Secret" error={problem}>
          <div className={userChoosesSecret(address) ? 'jf-with-action' : undefined}>
            <input
              value={address.secret ?? ''}
              data-testid="job-webhook-secret"
              onChange={(e) => setAddress(withSecret(address, e.target.value))}
            />
            {userChoosesSecret(address) ? (
              <button
                type="button"
                className="btn btn-lg"
                data-testid="job-webhook-generate"
                onClick={() => setAddress(withSecret(address, randomSecret()))}
              >
                Generate
              </button>
            ) : null}
          </div>
        </Field>
      ) : null}
      <Field label="Webhook URL">
        {url ? (
          <div className="jf-with-action">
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
        ) : (
          <input
            readOnly
            value="Made when you save"
            data-testid="job-webhook-url"
            aria-label="Webhook URL"
          />
        )}
      </Field>
      <VerificationFields trigger={address} setTrigger={setAddress} />
    </>
  );
}
