// Settings → Server (spec/14 § Server): which machine holds the chats, what it
// runs and how big its records are.

import React from 'react';
import { formatBytes, type ServerInfo } from '@patch/wire';
import { ApiError, api } from '../../api/rest';
import { loadCachedServerInfo, saveCachedServerInfo } from '../../lib/serverInfoCache';
import { SettingsSection } from '../SettingsSection';
import { SettingsPage } from './SettingsPage';
import { Row } from '../ui/Row';
import { ErrorLine, SettingsButton, ValueRow } from './ui';

export function ServerPage(): React.ReactElement {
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
  const tooOld = error instanceof ApiError && error.status === 404;
  const loading = info === undefined && error === null;
  return (
    <SettingsPage title="Server" testID="settings-page-server">
      {error ? (
        <ErrorLine
          testID="server-error"
          message={tooOld ? 'This server is too old to show this.' : error.message}
        />
      ) : null}
      {tooOld ? null : (
        <SettingsSection testID="server-info">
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
          <Row
            title="Move server"
            testID="server-move"
            right={
              <SettingsButton
                label="Move"
                variant="quiet"
                disabled
                onPress={() => undefined}
                testID="server-move-button"
              />
            }
          />
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
