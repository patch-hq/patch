// Settings → Agent access (spec/15 § Settings tab, design/permissions-v2/phone-settings.html): the rows that are not a
// plain choice. The four groups are ordinary choice rows of the registry.

import React from 'react';
import { setNewChatMode, useNewChatModes } from '@patch/client';
import { OptionPicker } from '../OptionPicker';
import { Row } from '../ui/Row';
import { ErrorLine, LoadLine } from './ui';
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
  return (
    <>
      {hosts
        .filter((h) => h.screen)
        .map((h) => (
          <Row
            key={h.hostId}
            testID={`access-screen-${h.hostId}`}
            title={h.name ?? h.hostId}
            right={<ScreenModePicker host={h} busy={busy === h.hostId} run={run} />}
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

/** Waits for the host's list, add and remove of trusted folders. */
export function AccessFolders(): React.ReactElement {
  return (
    <Row testID="access-folders-pending" title="Trusted folders" subtitle="Not available yet" />
  );
}
