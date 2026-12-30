// The device check's two dialogs (spec/10 § Device check): this device waiting to be allowed to approve, and another
// device asking, which this one can allow or deny. The flow is `@patch/client`'s; this draws it.

import type { JSX } from 'react';
import { useState } from 'react';
import { allowDevice, denyDevice, withdrawAsk, useCheckStore } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { deviceNoun } from '../check/useCheck.js';
import { Modal } from './Modal.js';

export function DeviceCheckPrompts(): JSX.Element | null {
  const join = useCheckStore((s) => s.join);
  const asking = useCheckStore((s) =>
    s.requests.find((r) => r.id !== (join?.phase === 'waiting' ? join.id : '')),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (join?.phase === 'waiting') {
    const title = `Confirm this ${deviceNoun()} on another device`;
    return (
      <Modal testId="check-waiting" label={title} className="modal-card si-modal" onClose={null}>
        <div className="si-head">
          <h2 className="modal-title">{title}</h2>
        </div>
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-lg"
            data-testid="check-waiting-cancel"
            onClick={() =>
              void withdrawAsk().catch((e: unknown) =>
                useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e as Error }),
              )
            }
          >
            Cancel
          </button>
        </div>
      </Modal>
    );
  }
  if (!asking) return null;

  const answer = async (call: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await call();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const title = `Let ${asking.label} approve agent requests?`;
  return (
    <Modal testId="check-allow-prompt" label={title} className="modal-card si-modal" onClose={null}>
      <div className="si-head">
        <h2 className="modal-title" data-testid="check-allow-title">
          {title}
        </h2>
      </div>
      {error ? (
        <p className="check-note" role="alert" data-testid="check-allow-error">
          {error}
        </p>
      ) : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-lg"
          data-testid="check-deny"
          disabled={busy}
          onClick={() => void answer(() => denyDevice(asking.id))}
        >
          Deny
        </button>
        <button
          type="button"
          className="btn btn-lg btn-primary"
          data-testid="check-allow"
          disabled={busy}
          onClick={() => void answer(() => allowDevice(asking.id))}
        >
          Allow
        </button>
      </div>
    </Modal>
  );
}
