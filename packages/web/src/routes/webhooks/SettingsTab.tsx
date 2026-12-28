// A webhook's settings: who sends to it, the URL to give them and the secret that proves it.
// Rotating the secret can keep the old one working for a while, so the sender can be changed
// without losing requests.

import { useRef, useState, type JSX } from 'react';
import { Eye, EyeOff, RotateCw } from 'lucide-react';
import type { KeepOldFor, WebhookAddressView } from '@patch/wire/jobs';
import { api } from '../../api/rest.js';
import { formatDateTime } from '../../lib/formatDateTime.js';
import { serverOrigin } from '../../lib/serverOrigin.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { CopyIcon } from './CopyIcon.js';
import { useWebhookWrite } from './hooks.js';
import {
  KEEP_WORDS,
  addressUrl,
  justCreated,
  needsSecret,
  senderOf,
  senderOptions,
  senderPatch,
} from './model.js';
import { randomSecret } from '@patch/client';
import { Select } from '../../components/Select.js';

const MASK = '•'.repeat(24);

function RotatePanel({
  address,
  onDone,
}: {
  address: WebhookAddressView;
  onDone(secret?: string): void;
}): JSX.Element {
  const [keep, setKeep] = useState<KeepOldFor>('24h');
  const rotate = useWebhookWrite(
    'update',
    () => api.rotateSecret(address.id, keep),
    (r) => onDone(r.secret),
  );
  return (
    <div className="wh-rot" data-testid="wh-rotate-panel">
      <div className="wh-rot-h">Rotate secret</div>
      <label className="wh-rot-l">
        Keep the old secret working for
        <Select
          value={keep}
          data-testid="wh-rotate-keep"
          onChange={(e) => setKeep(e.target.value as KeepOldFor)}
        >
          {KEEP_WORDS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
      </label>
      <div className="wh-actions">
        <button type="button" className="btn btn-lg" onClick={() => onDone()}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={rotate.isPending}
          data-testid="wh-rotate-go"
          onClick={() => rotate.mutate()}
        >
          Rotate
        </button>
      </div>
    </div>
  );
}

function Secret({ address }: { address: WebhookAddressView }): JSX.Element {
  const [shown, setShown] = useState(justCreated.has(address.id));
  const [rotating, setRotating] = useState(false);
  const end = useWebhookWrite('update', () => api.endPreviousSecret(address.id));
  const field = useRef<HTMLInputElement>(null);
  const secret = address.secret ?? '';
  return (
    <>
      <div className="wh-with-link">
        <input
          ref={field}
          readOnly
          aria-label="Secret"
          data-testid="wh-secret"
          value={shown ? secret : MASK}
        />
        <button
          type="button"
          className="btn wh-ib"
          title={shown ? 'Hide' : 'Show'}
          aria-label={shown ? 'Hide secret' : 'Show secret'}
          data-testid="wh-secret-show"
          onClick={() => setShown((s) => !s)}
        >
          {shown ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
        </button>
        <CopyIcon text={secret} title="Copy secret" testId="wh-secret-copy" selectRef={field} />
        <button
          type="button"
          className="btn wh-ib"
          title="Rotate secret"
          aria-label="Rotate secret"
          data-testid="wh-rotate"
          aria-expanded={rotating}
          onClick={() => setRotating((r) => !r)}
        >
          <RotateCw size={17} aria-hidden />
        </button>
      </div>
      {address.previousSecret ? (
        <div className="wh-oldsec" data-testid="wh-old-secret">
          Previous secret still accepted until {formatDateTime(address.previousSecret.until)}
          <button
            type="button"
            className="link-btn"
            data-testid="wh-end-old"
            disabled={end.isPending}
            onClick={() => end.mutate()}
          >
            End now
          </button>
        </div>
      ) : null}
      {rotating ? (
        <RotatePanel
          address={address}
          onDone={(next) => {
            if (next !== undefined) setShown(true);
            setRotating(false);
          }}
        />
      ) : null}
    </>
  );
}

export function SettingsTab({ address }: { address: WebhookAddressView }): JSX.Element {
  const confirm = useUiStore((s) => s.confirm);
  const saved = senderOf(address);
  const [sender, setSender] = useState(saved);
  const [for_, setFor] = useState(address.id);
  if (for_ !== address.id) {
    setFor(address.id);
    setSender(senderOf(address));
  }
  const dirty = sender !== saved;
  const save = useWebhookWrite('save', () =>
    api.patchAddress(address.id, {
      ...senderPatch(sender),
      ...(needsSecret(sender, address) ? { secret: randomSecret() } : {}),
    }),
  );
  const remove = useWebhookWrite(
    'delete',
    () => api.deleteAddress(address.id),
    () => {
      void useLayoutStore
        .getState()
        .closeWhere((r) => r.kind === 'webhook' && r.addressId === address.id);
    },
  );
  const options = senderOptions();
  return (
    <form
      className="wh-form"
      data-testid="wh-settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <label className="wh-fl">
        <span>Sender</span>
        <Select value={sender} data-testid="wh-sender" onChange={(e) => setSender(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </label>
      <div className="wh-fl">
        <span>URL</span>
        <div className="wh-with-link">
          <input
            readOnly
            aria-label="URL"
            data-testid="wh-url"
            value={addressUrl(serverOrigin(), address.id)}
          />
          <CopyIcon
            text={addressUrl(serverOrigin(), address.id)}
            title="Copy URL"
            testId="wh-url-copy"
          />
        </div>
      </div>
      {address.check.type !== 'none' && address.secret !== undefined ? (
        <div className="wh-fl">
          <span>Secret</span>
          <Secret address={address} />
        </div>
      ) : null}
      <div className="wh-bar">
        <button
          type="submit"
          className="btn btn-primary btn-lg"
          disabled={!dirty || save.isPending}
          data-testid="wh-save"
        >
          Save
        </button>
        <span className="wh-sp" />
        <button
          type="button"
          className="btn btn-ghost btn-danger btn-lg"
          data-testid="wh-delete"
          onClick={() => {
            void confirm({
              title: 'Delete webhook',
              message: `Delete ${address.name}? Its request log goes with it, and so do the subscriptions on it.`,
              confirmLabel: 'Delete',
              danger: true,
            }).then((ok) => {
              if (ok) remove.mutate();
            });
          }}
        >
          Delete
        </button>
      </div>
    </form>
  );
}
