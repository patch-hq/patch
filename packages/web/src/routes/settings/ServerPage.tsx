// Settings → Server (spec/14 § Server): which machine holds the chats, what it
// runs and how big its records are.

import { useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@patch/wire';
import { ApiError, api } from '../../api/rest.js';
import { useServerMoveStore } from '../../stores/serverMoveStore.js';
import { MoveChoose } from './move/MoveChoose.js';
import { MoveProgress } from './move/MoveProgress.js';
import { Group, Row, SettingsPage } from './ui.js';

export function ServerPage(): JSX.Element {
  const move = useServerMoveStore((s) => s.move);
  const [choosing, setChoosing] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['server'],
    queryFn: () => api.server(),
    retry: false,
  });
  const tooOld = error instanceof ApiError && error.status === 404;
  if (move) return <MoveProgress move={move} />;
  if (choosing) return <MoveChoose onClose={() => setChoosing(false)} />;
  return (
    <SettingsPage title="Server" testid="settings-server">
      {tooOld ? (
        <p className="set-error" role="alert">
          This server is too old to show this.
        </p>
      ) : (
        <>
          {error ? (
            <p className="set-error" role="alert">
              {error.message}
            </p>
          ) : null}
          <Group testid="server-info">
            <Row title="Running on" testid="server-machine">
              <span className="set-val">{data?.machine ?? '—'}</span>
            </Row>
            <Row title="Version" testid="server-version">
              <span className="set-val">{data?.version ?? '—'}</span>
            </Row>
            <Row title="Chat records" sub={data?.dataDir} testid="server-data">
              <span className="set-val">
                {data?.dataBytes === undefined ? '—' : formatBytes(data.dataBytes)}
              </span>
            </Row>
            {data?.backup ? (
              <Row
                title="Backups"
                sub={
                  data.backup.onDataDisk
                    ? 'Same disk: protects against corruption, not disk loss'
                    : undefined
                }
                testid="server-backup"
              >
                <span className="set-val" data-testid="server-backup-location">
                  {data.backup.directory}
                </span>
              </Row>
            ) : null}
            {data?.backup ? (
              <Row title="Last backup" testid="server-backup-last">
                <span className="set-val">
                  {data.backup.lastSuccessAt
                    ? new Date(data.backup.lastSuccessAt).toLocaleString()
                    : 'Never'}
                </span>
              </Row>
            ) : null}
            {data?.backup?.lastFailure ? (
              <Row
                title="Last failure"
                sub={data.backup.lastFailure.message}
                testid="server-backup-failure"
              >
                <span className="set-val">
                  {new Date(data.backup.lastFailure.at).toLocaleString()}
                </span>
              </Row>
            ) : null}
            <Row title="Move server" testid="server-move">
              <button
                type="button"
                className="btn"
                data-testid="server-move-open"
                onClick={() => setChoosing(true)}
              >
                Move
              </button>
            </Row>
          </Group>
        </>
      )}
    </SettingsPage>
  );
}
