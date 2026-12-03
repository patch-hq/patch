// Settings → Voice calls → Voice devices (spec/16 § Setting a device up): the
// devices paired to the account with their state, and adding one. A new device
// is in the list at once as "Waiting for device" and says what to give it; it
// turns Online when it connects. It answers however calls are set to be
// answered: there is nothing per device to choose.

import type { JSX } from 'react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { voiceDeviceState } from '@patch/wire/audio';
import { Chip, Row } from './ui.js';
import { useDevices, type LinkedDevice } from './DevicesPage.js';
import { problemText } from './sharedWrite.js';

/** Where the Voice PE firmware's web setup page lives. */
const VOICE_PE_SETUP_URL = 'https://patch-hq.github.io/patch-voice-pe/';

export function useVoiceDevices(): {
  devices: LinkedDevice[] | null;
  revoke: (surfaceId: string) => void;
} {
  const { devices, revoke } = useDevices();
  return { devices: devices?.filter((d) => d.surfaceKind === 'voice-device') ?? null, revoke };
}

/** What each step of connecting a new device needs: the address, the token, the setup page. */
function Connect({
  name,
  token,
  server,
  onDone,
}: {
  name: string;
  token: string;
  server: string;
  onDone: () => void;
}): JSX.Element {
  const [copied, setCopied] = useState<'server' | 'token' | null>(null);
  const copy = async (what: 'server' | 'token', text: string): Promise<void> => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
  };
  return (
    <div data-testid="voice-device-connect">
      <Row title="Open the setup page">
        <a
          className="set-btn"
          href={VOICE_PE_SETUP_URL}
          target="_blank"
          rel="noreferrer"
          data-testid="voice-device-open-setup"
        >
          Open
        </a>
      </Row>
      <Row title="Server address">
        <code className="set-code" data-testid="voice-device-server">
          {server}
        </code>
        <button
          type="button"
          className="set-btn"
          data-testid="voice-device-server-copy"
          onClick={() => void copy('server', server)}
        >
          {copied === 'server' ? 'Copied' : 'Copy address'}
        </button>
      </Row>
      <Row title="Token">
        <code className="set-code" data-testid="voice-device-token">
          {token}
        </code>
        <button
          type="button"
          className="set-btn"
          data-testid="voice-device-token-copy"
          onClick={() => void copy('token', token)}
        >
          {copied === 'token' ? 'Copied' : 'Copy token'}
        </button>
      </Row>
      <Row title={name}>
        <button
          type="button"
          className="set-btn"
          data-testid="voice-device-add-close"
          onClick={onDone}
        >
          Done
        </button>
      </Row>
    </div>
  );
}

/** The rows of the Voice devices section. */
export function VoiceDevicesRows(): JSX.Element {
  const qc = useQueryClient();
  const { devices, revoke } = useVoiceDevices();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<{
    name: string;
    token: string;
    server: string;
  } | null>(null);

  const add = async (): Promise<void> => {
    const label = name.trim();
    if (label === '') return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.addDevice('voice-device', label);
      // The server's public address when it has one, else the one this browser reached it by.
      setConnecting({
        name: label,
        token: res.token,
        server: res.serverUrl ?? window.location.origin,
      });
      setNaming(false);
      setName('');
      // The new device is in the list at once, waiting for it to connect.
      await qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      setError(problemText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {devices === null ? <Row title="Loading…" /> : null}
      {devices?.map((d) => {
        const st = voiceDeviceState(d);
        return (
          <Row
            key={d.surfaceId}
            title={d.label}
            {...(d.fwVersion ? { sub: `Firmware ${d.fwVersion}` } : {})}
            testid={`device-${d.surfaceId}`}
          >
            <Chip
              {...(st.state === 'off' ? {} : { state: st.state })}
              testid={`device-${d.surfaceId}-state`}
            >
              {st.text}
            </Chip>
            <button
              type="button"
              className="set-btn ghost"
              data-testid={`device-revoke-${d.surfaceId}`}
              onClick={() => revoke(d.surfaceId)}
            >
              Revoke
            </button>
          </Row>
        );
      })}
      {connecting !== null ? (
        <Connect
          name={`Connect ${connecting.name}`}
          token={connecting.token}
          server={connecting.server}
          onDone={() => setConnecting(null)}
        />
      ) : naming ? (
        <>
          <Row title="Name">
            <input
              type="text"
              aria-label="Name"
              data-testid="voice-device-label"
              placeholder="Kitchen"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void add();
              }}
            />
          </Row>
          {error ? (
            <p className="set-error" data-testid="voice-device-add-error">
              {error}
            </p>
          ) : null}
          <Row title="">
            <button
              type="button"
              className="set-btn primary"
              data-testid="voice-device-add-submit"
              disabled={busy || name.trim() === ''}
              onClick={() => void add()}
            >
              Add device
            </button>
          </Row>
        </>
      ) : (
        <Row title="">
          <button
            type="button"
            className="set-btn"
            data-testid="voice-device-add-open"
            onClick={() => setNaming(true)}
          >
            Add device
          </button>
        </Row>
      )}
    </>
  );
}
