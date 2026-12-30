import { useRef, useState, type JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import { useProjects } from '../lib/projects.js';
import { folderName, shortHomePath } from '@patch/wire';
import { FolderPicker } from './FolderPicker.js';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';
import { useChatList, useHostNames } from '@patch/client';
import { buildFolderGroups } from '../lib/hostFolders.js';
import { Select } from './Select.js';

interface Props {
  hostId: string;
  folder: string;
  /** A folder means nothing without its host, so they change together. */
  onChange(hostId: string, folder: string): void;
  testid: string;
}

/**
 * A folder on a host: the host, when there is more than one, then the folder
 * on it, chosen with the same picker as a new chat. With exactly one host there
 * is nothing to choose between, so the folder is chosen on it even before the
 * caller names a host.
 */
export function HostFolderPicker({ hostId, folder, onChange, testid }: Props): JSX.Element {
  const chats = useChatList();
  const hostNames = useHostNames();
  const data = useProjects();
  const groups = buildFolderGroups({
    registry: data?.hosts ?? [],
    chats: chats.map((c) => ({ chatId: c.chatId, folder: c.folder, hostId: c.hostId })),
    hostNames,
    includeHostId: hostId,
  });
  const only = groups.length === 1 ? (groups[0]?.hostId ?? '') : '';
  const host = hostId || only;
  const projects = groups.find((g) => g.hostId === host)?.folders ?? [];
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  useDismissOnClickOff(open, [anchor], () => setOpen(false));

  return (
    <div
      className="jf-folder"
      ref={anchor}
      onKeyDown={(e) => {
        // Handled here, so a dialog around the picker stays open.
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        setOpen(false);
      }}
    >
      <div className="jf-folder-row">
        {groups.length > 1 ? (
          <Select
            aria-label="Host"
            value={hostId}
            data-testid={`${testid}-host`}
            onChange={(e) => {
              // The folder belongs to the old host's disk, so the choice starts again there.
              onChange(e.target.value, '');
              setOpen(true);
            }}
          >
            {hostId === '' ? (
              <option value="" disabled>
                Select a host…
              </option>
            ) : null}
            {groups.map((g) => (
              <option key={g.hostId} value={g.hostId}>
                {g.label}
              </option>
            ))}
          </Select>
        ) : null}
        <button
          type="button"
          className="jf-pick"
          data-testid={testid}
          data-host-id={host}
          data-folder={folder}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={host === ''}
          title={folder || undefined}
          onClick={() => setOpen(!open)}
        >
          {folder ? (
            <>
              <span className="jf-pick-name">{folderName(folder)}</span>
              <span className="jf-pick-path">{shortHomePath(folder)}</span>
            </>
          ) : (
            <span className="jf-pick-name">
              {groups.length === 0 ? 'No hosts connected' : 'Choose a folder…'}
            </span>
          )}
          <ChevronDown size={16} aria-hidden />
        </button>
      </div>
      {open && host !== '' ? (
        <FolderPicker
          key={host}
          hostId={host}
          projects={projects}
          selected={folder}
          onChoose={(path) => {
            onChange(host, path);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
