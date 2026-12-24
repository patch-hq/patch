// Settings → Devices → Add a screen (spec/16 § Screens).
//
// A screen is set up with a long-lived device token, minted here and shown
// once; revoking the screen in the list cuts it off. It is opened at an address
// that carries its token, on any browser or tablet, so there is nothing to type
// in. (A voice device is added from Settings → Voice calls.)

import type { JSX } from 'react';
import { useRef, useState } from 'react';
import { screenAddress } from '@patch/wire/device-control';
import { api } from '../api/rest.js';
import { VoiceTrustRow } from '../routes/settings/VoiceTrust.js';
import { COPY_FAILED, useCopy } from '../lib/useCopy.js';
import { serverOrigin } from '../lib/serverOrigin.js';

export function AddDevice({ onClose }: { onClose: () => void }): JSX.Element {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [surfaceId, setSurfaceId] = useState<string | null>(null);
  const server = serverOrigin();
  const id = 'screen';

  const add = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.addDevice('screen', label.trim());
      setToken(res.token);
      setSurfaceId(res.surfaceId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // What is copied: the screen's address, token inside.
  const secret = token === null ? '' : screenAddress(server, token);

  const copyRef = useRef<HTMLElement | null>(null);
  const { state: copyState, copy } = useCopy(secret, copyRef);

  return (
    <div className="set-pair" data-testid={`${id}-add-panel`}>
      {token === null ? (
        <>
          <label className="set-field">
            <span className="set-row-title">Name</span>
            <input
              data-testid={`${id}-label`}
              placeholder="Kitchen screen"
              value={label}
              maxLength={60}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          {error ? (
            <p className="set-error" data-testid={`${id}-add-error`}>
              {error}
            </p>
          ) : null}
          <div className="set-actions">
            <button
              type="button"
              className="btn"
              data-testid={`${id}-add-submit`}
              disabled={busy || label.trim().length === 0}
              onClick={() => void add()}
            >
              Add screen
            </button>
            <button type="button" className="btn" data-testid={`${id}-add-close`} onClick={onClose}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="set-sub">
            Open this address on the screen. It is shown only now, and it is the screen&apos;s key.
          </p>
          {surfaceId === null ? null : <VoiceTrustRow surfaceId={surfaceId} />}
          <code className="set-code" data-testid="screen-address" ref={copyRef}>
            {secret}
          </code>
          {copyState === 'failed' ? (
            <p className="set-error" role="alert" data-testid="screen-address-copy-failed">
              {COPY_FAILED}
            </p>
          ) : null}
          <div className="set-actions">
            <a
              className="btn"
              data-testid="screen-open"
              href={secret}
              target="_blank"
              rel="noreferrer"
            >
              Open on this device
            </a>
            <button type="button" className="btn" data-testid="screen-address-copy" onClick={copy}>
              {copyState === 'copied' ? 'Copied' : 'Copy address'}
            </button>
            <button type="button" className="btn" data-testid="screen-add-close" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </div>
  );
}
