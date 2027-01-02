// Settings → Agent access (spec/14 § Settings, design/permissions-v2/settings.html): the rows that are not a plain
// choice. The four groups are ordinary choice rows of the registry.

import type { JSX } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { folderName, shortHomePath } from '@patch/wire';
import { NO_SCREENS, setNewChatMode, useNewChatModes, usePresenceStore } from '@patch/client';
import { api } from '../../api/rest.js';
import { Select } from '../../components/Select.js';
import { HostFolderPicker } from '../../components/HostFolderPicker.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { LoadNote, Row } from './ui.js';
import { hostLabel } from './hostScope.js';
import { sendToHost } from './hostWrite.js';
import { ScreenModeSelect } from './ComputerUseGroups.js';

/** A row for each computer that reports screen control: the same setting as the computer's own page. */
export function AccessScreensRows(): JSX.Element {
  const read = useQuery({ queryKey: ['computer-use'], queryFn: () => api.computerUse() });
  const { view, retry } = useQueryView(read, ['computer-use']);
  const hosts = (read.data?.hosts ?? []).filter((h) => h.screen || h.error !== undefined);
  return (
    <>
      <LoadNote
        view={view}
        failed={`Couldn’t check: ${(read.error as Error | null)?.message}`}
        onRetry={retry}
        testid="access-screens-load"
      />
      {view === 'shown' && hosts.length === 0 ? <Row title={NO_SCREENS} /> : null}
      {hosts.map((h) => (
        <Row
          key={h.hostId}
          title={h.name ?? h.hostId}
          sub={h.screen ? undefined : h.error}
          testid={`access-screen-${h.hostId}`}
        >
          {h.screen ? <ScreenModeSelect host={h} /> : null}
        </Row>
      ))}
    </>
  );
}

/** A row for each connected provider: the mode its new chats start in. */
export function AccessFilesRows(): JSX.Element {
  const rows = useNewChatModes();
  return (
    <>
      {rows.map((row) => (
        <Row key={row.provider} title={row.label} testid={`access-files-${row.provider}`}>
          <Select
            aria-label={`Files and commands in new ${row.label} chats`}
            value={row.value}
            onChange={(e) => void setNewChatMode(row, e.target.value as typeof row.value)}
          >
            {row.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Row>
      ))}
    </>
  );
}

const FOLDERS_SHOWN = 5;

/** Every computer's trusted folders, the first few with the computer's name and Remove, then Add folder. */
export function AccessFoldersRows(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const [all, setAll] = useState(false);
  const [target, setTarget] = useState({ hostId: '', folder: '' });
  const folders = Object.entries(hosts).flatMap(([hostId, h]) =>
    (h.host?.trustedFolders ?? []).map((path) => ({ hostId, host: h, path })),
  );
  const shown = all ? folders : folders.slice(0, FOLDERS_SHOWN);
  return (
    <>
      {shown.map(({ hostId, host, path }) => (
        <Row
          key={`${hostId}:${path}`}
          title={folderName(path)}
          sub={`${hostLabel(host) ?? ''} · ${shortHomePath(path)}`}
          testid={`access-folder-${hostId}`}
        >
          <button
            type="button"
            className="btn"
            onClick={() => sendToHost(host, { type: 'host.trusted_folder_remove', hostId, path })}
          >
            Remove
          </button>
        </Row>
      ))}
      {folders.length > FOLDERS_SHOWN && !all ? (
        <Row title="" testid="access-folders-all">
          <button type="button" className="btn" onClick={() => setAll(true)}>
            Show all {folders.length}
          </button>
        </Row>
      ) : null}
      <Row title="Add folder" testid="access-folder-add">
        <HostFolderPicker
          testid="access-folder-pick"
          hostId={target.hostId}
          folder={target.folder}
          onChange={(hostId, folder) => {
            const host = hosts[hostId];
            if (
              folder !== '' &&
              host &&
              sendToHost(host, { type: 'host.trusted_folder_add', hostId, path: folder })
            ) {
              setTarget({ hostId, folder: '' });
            } else setTarget({ hostId, folder });
          }}
        />
      </Row>
    </>
  );
}
