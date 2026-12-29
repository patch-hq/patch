// Settings → Devices → TV (spec/16 § TV): pairing, the bedtime, the PIN and
// whether the TV is there. The PIN is write-only: it is set here, entered on
// the TV, and never shown again.

import type { JSX } from 'react';
import { useState } from 'react';
import { problemText, usePreferencesStore } from '@patch/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tvSetupCommands } from '@patch/wire/device-control';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Group, LoadNote, OnlineDot, Row } from './ui.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { useDevices } from './DevicesRows.js';
import { errorCopy } from '@patch/wire';
import { serverOrigin } from '../../lib/serverOrigin.js';

function AddTv({ onClose }: { onClose: () => void }): JSX.Element {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const server = serverOrigin();
  const qc = useQueryClient();

  const add = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.addDevice('tv', label.trim());
      setToken(res.token);
      void usePreferencesStore.getState().load();
      void qc.invalidateQueries({ queryKey: ['tv'] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const commands =
    token === null
      ? ''
      : tvSetupCommands({
          tvAddress: '<tv-ip>:5555',
          apkPath: 'patch-tv.apk',
          server,
          token,
        }).join('\n');

  return (
    <div className="set-pair" data-testid="tv-add-panel">
      {token === null ? (
        <>
          <label className="set-field">
            <span className="set-row-title">Name</span>
            <input
              data-testid="tv-label"
              placeholder="Lounge TV"
              value={label}
              maxLength={60}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          {error ? (
            <p className="set-error" data-testid="tv-add-error">
              {error}
            </p>
          ) : null}
          <div className="set-actions">
            <button
              type="button"
              className="btn"
              data-testid="tv-add-submit"
              disabled={busy || label.trim().length === 0}
              onClick={() => void add()}
            >
              Add TV
            </button>
            <button type="button" className="btn" data-testid="tv-add-close" onClick={onClose}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="set-sub">
            Turn on network debugging on the TV, download the Patch TV app from{' '}
            <code>{`${server}/api/download/patch-tv.apk`}</code>, then run these on a computer on
            the same network (swap in the TV&apos;s address) and choose Connect on the TV. The token
            is shown only now.
          </p>
          <code
            className="set-code"
            data-testid="tv-setup-commands"
            style={{ whiteSpace: 'pre-wrap' }}
          >
            {commands}
          </code>
          <div className="set-actions">
            <button
              type="button"
              className="btn"
              data-testid="tv-setup-copy"
              onClick={() => {
                void navigator.clipboard.writeText(commands).then(() => setCopied(true));
              }}
            >
              {copied ? 'Copied' : 'Copy commands'}
            </button>
            <button type="button" className="btn" data-testid="tv-add-close" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function TvGroup(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const pushOk = useUiStore((s) => s.pushOk);
  const { revoke } = useDevices();
  const [adding, setAdding] = useState(false);
  const [pin, setPin] = useState('');
  const tvQuery = useQuery({
    queryKey: ['tv'],
    queryFn: () => api.tv(),
    refetchInterval: 10_000,
  });
  const tv = tvQuery.data;
  const read = useQueryView(tvQuery, ['tv']);
  const bedtime = useMutation({
    mutationFn: (v: { start: string; end: string | null }) => api.setTvBedtime(v.start, v.end),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tv'] }),
    onError: (e) => pushError(errorCopy.failed('save'), { detail: e as Error }),
  });
  const pinMut = useMutation({
    mutationFn: (p: string) => api.setTvPin(p),
    onSuccess: () => {
      setPin('');
      pushOk('PIN saved');
      void qc.invalidateQueries({ queryKey: ['tv'] });
    },
    onError: (e) => pushError(errorCopy.failed('save'), { detail: e as Error }),
  });

  return (
    <Group label="TV" testid="settings-tv">
      {tv === undefined ? (
        <LoadNote
          view={read.view}
          failed={`Could not read the TV settings: ${problemText(tvQuery.error)}`}
          onRetry={read.retry}
        />
      ) : (
        <>
          {tv.tvs.length === 0 ? (
            <Row title="None yet" testid="tv-empty" />
          ) : (
            tv.tvs.map((t) => (
              <Row
                key={t.id}
                testid={`tv-${t.id}`}
                title={
                  <>
                    <OnlineDot online={t.online} /> {t.label}
                  </>
                }
                sub={t.online ? 'Online' : 'Offline'}
              >
                <button
                  type="button"
                  className="btn btn-ghost btn-danger"
                  data-testid={`tv-revoke-${t.id}`}
                  onClick={() => {
                    revoke(t.id);
                    void qc.invalidateQueries({ queryKey: ['tv'] });
                  }}
                >
                  Revoke
                </button>
              </Row>
            ))
          )}
          <Row
            title="Bedtime"
            sub="The TV goes to standby at the start, and asks for the PIN if woken until the end."
          >
            <input
              type="time"
              data-testid="tv-bedtime-start"
              value={tv.bedtimeStart}
              onChange={(e) =>
                bedtime.mutate({
                  start: e.target.value,
                  end: tv.bedtimeEndIsDefault ? null : tv.bedtimeEnd,
                })
              }
            />
            <input
              type="time"
              data-testid="tv-bedtime-end"
              value={tv.bedtimeEnd}
              onChange={(e) => bedtime.mutate({ start: tv.bedtimeStart, end: e.target.value })}
            />
          </Row>
          <Row
            title="PIN"
            sub={
              tv.pinSet
                ? 'Set. Enter a new one to change it.'
                : 'Not set: a locked TV cannot be opened.'
            }
          >
            <input
              type="password"
              inputMode="numeric"
              data-testid="tv-pin"
              placeholder="4 to 8 digits"
              value={pin}
              maxLength={8}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
            <button
              type="button"
              className="btn"
              data-testid="tv-pin-save"
              disabled={pin.length < 4 || pinMut.isPending}
              onClick={() => pinMut.mutate(pin)}
            >
              {tv.pinSet ? 'Change PIN' : 'Set PIN'}
            </button>
          </Row>
          <Row
            title="Tonight"
            sub={tv.problem ?? tv.lockedReason ?? 'Not locked.'}
            testid="tv-status"
          />
        </>
      )}
      {adding ? (
        <div className="set-row stack">
          <AddTv onClose={() => setAdding(false)} />
        </div>
      ) : (
        <Row title="Add a TV">
          <button
            type="button"
            className="btn"
            data-testid="tv-add-open"
            onClick={() => setAdding(true)}
          >
            Add TV
          </button>
        </Row>
      )}
    </Group>
  );
}
