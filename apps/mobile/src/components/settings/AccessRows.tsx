// Settings → Agent access (spec/15 § Settings tab, design/permissions-v2/phone-settings.html): the rows that are not a
// plain choice. The four groups are ordinary choice rows of the registry.

import React from 'react';
import {
  NO_SCREENS,
  hostNameOf,
  setNewChatMode,
  useNewChatModes,
  usePresenceStore,
} from '@patch/client';
import { folderName, shortHomePath } from '@patch/wire';
import { FolderButton } from '../FolderButton';
import { NoticeRow } from './hostText';
import { sendToHost } from './hostSend';
import { OptionPicker } from '../OptionPicker';
import { Row } from '../ui/Row';
import { ErrorLine, LoadLine, SettingsButton } from './ui';
import { ScreenModePicker, useComputerHosts } from './ComputerUseSection';

/** A row for each computer that reports screen control: the same setting as the computer's own page. */
export function AccessScreens(): React.ReactElement | null {
  const { read, busy, run } = useComputerHosts();
  const { value: hosts, error, retry, view } = read;
  if (hosts === undefined)
    return (
      <LoadLine view={view} failed={`Couldn’t check: ${error}`} onRetry={() => void retry()} />
    );
  if (error !== null)
    return <ErrorLine message={`Couldn’t check: ${error}`} onRetry={() => void retry()} />;
  const shown = hosts.filter((h) => h.screen || h.error !== undefined);
  if (shown.length === 0) return <NoticeRow testID="access-screens-none" text={NO_SCREENS} />;
  return (
    <>
      {shown.map((h) => (
        <Row
          key={h.hostId}
          testID={`access-screen-${h.hostId}`}
          title={h.name ?? h.hostId}
          subtitle={h.screen ? undefined : h.error}
          right={
            h.screen ? <ScreenModePicker host={h} busy={busy === h.hostId} run={run} /> : undefined
          }
        />
      ))}
    </>
  );
}

/** A row for each connected provider: the mode its new chats start in. */
export function AccessFiles(): React.ReactElement {
  const rows = useNewChatModes();
  return (
    <>
      {rows.map((row) => (
        <Row
          key={row.provider}
          testID={`access-files-${row.provider}`}
          title={row.label}
          right={
            <OptionPicker
              testID={`access-files-mode-${row.provider}`}
              selectedId={row.value}
              selectedLabel={row.options.find((o) => o.value === row.value)?.label ?? row.value}
              options={row.options.map((o) => ({ id: o.value, label: o.label }))}
              onSelect={(value) => void setNewChatMode(row, value as typeof row.value)}
            />
          }
        />
      ))}
    </>
  );
}

const FOLDERS_SHOWN = 5;

/** Every computer's trusted folders, the first few with the computer's name and Remove, then Add folder. */
export function AccessFolders(): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const [all, setAll] = React.useState(false);
  const [target, setTarget] = React.useState({ hostId: '', folder: '' });
  const folders = Object.entries(hosts).flatMap(([hostId, h]) =>
    (h.host?.trustedFolders ?? []).map((path) => ({ hostId, host: hostNameOf(h), path })),
  );
  const shown = all ? folders : folders.slice(0, FOLDERS_SHOWN);
  return (
    <>
      {shown.map(({ hostId, host, path }) => (
        <Row
          key={`${hostId}:${path}`}
          testID={`access-folder-${hostId}`}
          title={folderName(path)}
          subtitle={`${host ?? ''} · ${shortHomePath(path)}`}
          right={
            <SettingsButton
              variant="quiet"
              testID={`access-folder-remove-${hostId}`}
              label="Remove"
              onPress={() =>
                sendToHost(
                  hostId,
                  { type: 'host.trusted_folder_remove', hostId, path },
                  'untrust folder',
                )
              }
            />
          }
        />
      ))}
      {folders.length > FOLDERS_SHOWN && !all ? (
        <Row
          testID="access-folders-all"
          title={`Show all ${folders.length}`}
          onPress={() => setAll(true)}
        />
      ) : null}
      <Row
        testID="access-folder-add"
        title="Add folder"
        stack
        right={
          <FolderButton
            testID="access-folder-pick"
            hostId={target.hostId}
            folder={target.folder}
            onPick={(hostId, folder) => {
              const sent = sendToHost(
                hostId,
                { type: 'host.trusted_folder_add', hostId, path: folder },
                'trust folder',
              );
              setTarget({ hostId, folder: sent ? '' : folder });
            }}
          />
        }
      />
    </>
  );
}
