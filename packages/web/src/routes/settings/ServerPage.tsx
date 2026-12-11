// Settings → Server (spec/14 § Server): which machine holds the chats, what it
// runs and how big its records are.

import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@patch/wire';
import { ApiError, api } from '../../api/rest.js';
import { Group, Row, SettingsPage } from './ui.js';

export function ServerPage(): JSX.Element {
  const { data, error } = useQuery({
    queryKey: ['server'],
    queryFn: () => api.server(),
    retry: false,
  });
  const tooOld = error instanceof ApiError && error.status === 404;
  return (
    <SettingsPage
      title="Server"
      intro="Holds every chat, so you can read them when the computer running them is off."
      testid="settings-server"
    >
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
            <Row title="Move server" testid="server-move">
              {/* TODO(piece 3): open the move flow */}
              <button type="button" className="set-btn" disabled>
                Move
              </button>
            </Row>
          </Group>
        </>
      )}
    </SettingsPage>
  );
}
