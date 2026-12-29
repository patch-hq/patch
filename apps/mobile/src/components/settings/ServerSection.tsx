// Settings → Server (spec/14 § Server): which machine holds the chats, what it runs and how big its
// records are.

import React from 'react';
import { formatBytes, type ServerInfo } from '@patch/wire';
import { SERVER_LACKS_IT, useRetryView, type LoadView } from '@patch/client';
import { ApiError, api } from '../../api/rest';
import { loadCachedServerInfo, saveCachedServerInfo } from '../../lib/serverInfoCache';
import { ErrorLine, LoadLine, ValueRow } from './ui';

function useServerInfo(): {
  info: ServerInfo | undefined;
  error: Error | null;
  view: LoadView;
  retry(): void;
} {
  const [info, setInfo] = React.useState<ServerInfo | undefined>(loadCachedServerInfo);
  const [error, setError] = React.useState<Error | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setError(null);
    api.server().then(
      (fresh) => {
        if (!live) return;
        setInfo(fresh);
        saveCachedServerInfo(fresh);
      },
      (e: Error) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const { view, retry } = useRetryView(
    { hasValue: info !== undefined, pending: error === null, error: error?.message ?? null },
    () => setAttempt((n) => n + 1),
  );
  return { info, error, view, retry };
}

export function ServerInfoRows(): React.ReactElement | null {
  const { info, error, view, retry } = useServerInfo();
  const tooOld = error instanceof ApiError && error.status === 404;
  const loading = view === 'loading';
  return (
    <>
      {info === undefined && view !== 'loading' ? (
        <LoadLine
          view={view}
          failed={tooOld ? SERVER_LACKS_IT : (error?.message ?? '')}
          onRetry={retry}
          testID="server-error"
        />
      ) : error !== null ? (
        <ErrorLine testID="server-error" message={error.message} onRetry={retry} />
      ) : null}
      {tooOld && info === undefined ? null : (
        <>
          <ValueRow
            label="Running on"
            value={info?.machine}
            loading={loading}
            testID="server-machine"
          />
          <ValueRow
            label="Version"
            value={info?.version}
            loading={loading}
            testID="server-version"
          />
          <ValueRow
            label="Chat records"
            value={info && (info.dataBytes === undefined ? '—' : formatBytes(info.dataBytes))}
            subtitle={info?.dataDir}
            loading={loading}
            testID="server-data"
          />
        </>
      )}
    </>
  );
}
