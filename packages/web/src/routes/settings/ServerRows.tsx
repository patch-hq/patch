// The Server rows: which machine holds the chats, how big the records are, and moving it.

import { useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@patch/wire';
import { SERVER_LACKS_IT } from '@patch/client';
import { ApiError, api } from '../../api/rest.js';
import { useServerMoveStore } from '../../stores/serverMoveStore.js';
import { MoveChoose } from './move/MoveChoose.js';
import { MoveProgress } from './move/MoveProgress.js';
import { Group, Row } from './ui.js';

function useServerInfo() {
  return useQuery({ queryKey: ['server'], queryFn: () => api.server(), retry: false });
}

/** Why the server could not be read, or nothing. */
function ServerError({ error }: { error: Error | null }): JSX.Element | null {
  if (error === null) return null;
  const tooOld = error instanceof ApiError && error.status === 404;
  return (
    <p className="set-error" role="alert">
      {tooOld ? SERVER_LACKS_IT : error.message}
    </p>
  );
}

export function ServerInfoRows(): JSX.Element {
  const { data, error } = useServerInfo();
  if (error !== null) return <ServerError error={error} />;
  return (
    <>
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
    </>
  );
}

export function ServerMoveRow(): JSX.Element {
  const move = useServerMoveStore((s) => s.move);
  const [choosing, setChoosing] = useState(false);
  if (move) return <MoveProgress move={move} />;
  if (choosing) return <MoveChoose onClose={() => setChoosing(false)} />;
  return (
    <Group>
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
  );
}
