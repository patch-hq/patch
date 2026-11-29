// Settings → Add a voice device, or a screen (spec/16 § Setting a device up).
//
// A device is set up with Patch's address and a long-lived device token. The
// token is minted here and shown once; revoking the device in the list cuts
// it off. A voice device takes the address and token on its own setup page; a
// screen is opened at an address that carries its token, on any browser or
// tablet, so there is nothing to type in.

import type { JSX } from 'react';
import { useState } from 'react';
import { screenAddress } from '@patch/wire/device-control';
import { api } from '../api/rest.js';

type Kind = 'voice-device' | 'screen';

/** Where the Voice PE firmware's web setup page lives. */
const VOICE_PE_SETUP_URL = 'https://patch-hq.github.io/patch-voice-pe/';

export function AddDevice({ kind, onClose }: { kind: Kind; onClose: () => void }): JSX.Element {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const server = window.location.origin;
  const id = kind === 'screen' ? 'screen' : 'voice-device';

  const add = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.addDevice(kind, label.trim());
      setToken(res.token);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // What is copied: a screen's address (token inside), a voice device's bare token.
  const secret = token === null ? '' : kind === 'screen' ? screenAddress(server, token) : token;

  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(secret);
    setCopied(true);
  };

  return (
    <div className="set-pair" data-testid={`${id}-add-panel`}>
      {token === null ? (
        <>
          <label className="set-field">
            <span className="set-row-title">Name</span>
            <input
              data-testid={`${id}-label`}
              placeholder={kind === 'screen' ? 'Kitchen screen' : 'Kitchen'}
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
              className="set-btn"
              data-testid={`${id}-add-submit`}
              disabled={busy || label.trim().length === 0}
              onClick={() => void add()}
            >
              {kind === 'screen' ? 'Add screen' : 'Create token'}
            </button>
            <button
              type="button"
              className="set-btn"
              data-testid={`${id}-add-close`}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </>
      ) : kind === 'screen' ? (
        <>
          <p className="set-sub">
            Open this address on the screen. It is shown only now, and it is the screen&apos;s key.
          </p>
          <code className="set-code" data-testid="screen-address">
            {secret}
          </code>
          <div className="set-actions">
            <a
              className="set-btn"
              data-testid="screen-open"
              href={secret}
              target="_blank"
              rel="noreferrer"
            >
              Open on this device
            </a>
            <button
              type="button"
              className="set-btn"
              data-testid="screen-address-copy"
              onClick={() => void copy()}
            >
              {copied ? 'Copied' : 'Copy address'}
            </button>
            <button
              type="button"
              className="set-btn"
              data-testid="screen-add-close"
              onClick={onClose}
            >
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="set-sub">
            Set the device up with this server address and token. The token is shown only now.
          </p>
          <code className="set-code" data-testid="voice-device-server">
            {server}
          </code>
          <code className="set-code" data-testid="voice-device-token">
            {token}
          </code>
          <p className="set-sub">
            For a Home Assistant Voice PE, open the{' '}
            <a href={VOICE_PE_SETUP_URL} target="_blank" rel="noreferrer">
              setup page
            </a>
            .
          </p>
          <div className="set-actions">
            <button
              type="button"
              className="set-btn"
              data-testid="voice-device-token-copy"
              onClick={() => void copy()}
            >
              {copied ? 'Copied' : 'Copy token'}
            </button>
            <button
              type="button"
              className="set-btn"
              data-testid="voice-device-add-close"
              onClick={onClose}
            >
              Done
            </button>
          </div>
        </>
      )}
    </div>
  );
}
