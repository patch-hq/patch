// Settings → Agent access (spec/14 § Settings, design/permissions-v2/settings.html): the rows that are not a plain
// choice. The four groups are ordinary choice rows of the registry.

import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { setNewChatMode, useNewChatModes } from '@patch/client';
import { api } from '../../api/rest.js';
import { Select } from '../../components/Select.js';
import { Row } from './ui.js';
import { ScreenModeSelect } from './ComputerUseGroups.js';

/** A row for each computer that reports screen control: the same setting as the computer's own page. */
export function AccessScreensRows(): JSX.Element {
  const { data } = useQuery({ queryKey: ['computer-use'], queryFn: () => api.computerUse() });
  const hosts = (data?.hosts ?? []).filter((h) => h.screen);
  return (
    <>
      {hosts.map((h) => (
        <Row key={h.hostId} title={h.name ?? h.hostId} testid={`access-screen-${h.hostId}`}>
          <ScreenModeSelect host={h} />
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

/** Waits for the host's list, add and remove of trusted folders. */
export function AccessFoldersRows(): JSX.Element {
  return <Row title="Trusted folders" sub="Not available yet" testid="access-folders-pending" />;
}
