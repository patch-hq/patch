// Settings → Server (spec/14 § Server): which machine holds the chats, what it runs, how big its
// records are and how its backups are doing.

import React from 'react';
import { formatBytes, type ServerInfo } from '@patch/wire';
import { ApiError, api } from '../../api/rest';
import { loadCachedServerInfo, saveCachedServerInfo } from '../../lib/serverInfoCache';
import { ErrorLine, ValueRow } from './ui';

function useServerInfo(): { info: ServerInfo | undefined; error: Error | null } {
  const [info, setInfo] = React.useState<ServerInfo | undefined>(loadCachedServerInfo);
  const [error, setError] = React.useState<Error | null>(null);
  React.useEffect(() => {
    api
      .server()
      .then((fresh) => {
        setError(null);
        setInfo(fresh);
        saveCachedServerInfo(fresh);
      })
      .catch((e: Error) => setError(e));
  }, []);
  return { info, error };
}

export function ServerInfoRows(): React.ReactElement | null {
  const { info, error } = useServerInfo();
  const tooOld = error instanceof ApiError && error.status === 404;
  const loading = info === undefined && error === null;
  return (
    <>
      {error ? (
        <ErrorLine
          testID="server-error"
          message={tooOld ? 'This server is too old to show this.' : error.message}
        />
      ) : null}
      {tooOld ? null : (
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

const when = (iso: string): string => new Date(iso).toLocaleString();

export function ServerBackups(): React.ReactElement | null {
  const { info } = useServerInfo();
  const backup = info?.backup;
  if (backup === undefined) return null;
  return (
    <>
      <ValueRow
        label="Backups"
        value={backup.directory}
        subtitle={
          backup.onDataDisk ? 'Same disk: protects against corruption, not disk loss' : undefined
        }
        testID="server-backup-location"
      />
      <ValueRow
        label="Last backup"
        value={backup.lastSuccessAt ? when(backup.lastSuccessAt) : 'Never'}
        testID="server-backup-last"
      />
      {backup.lastFailure ? (
        <ValueRow
          label="Last failure"
          value={when(backup.lastFailure.at)}
          subtitle={backup.lastFailure.message}
          testID="server-backup-failure"
        />
      ) : null}
    </>
  );
}
