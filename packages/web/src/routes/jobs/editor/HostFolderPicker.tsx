import { useRef, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { folderName, shortHomePath } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { FolderPicker } from '../../../components/FolderPicker.js';
import { useDismissOnClickOff } from '../../../lib/dismissOnClickOff.js';
import { useChatStore } from '../../../stores/chatStore.js';
import { usePresenceStore } from '../../../stores/presenceStore.js';
import { buildFolderGroups } from './pickers.js';

interface Props {
  hostId: string;
  folder: string;
  /** A folder means nothing without its host, so they change together. */
  onChange(hostId: string, folder: string): void;
  label?: string;
  testid: string;
  error?: string | undefined;
}

/**
 * Where a job runs (spec/14 § Jobs view): the host, when there is more than
 * one, then the folder on it, chosen with the same picker as a new chat.
 */
export function HostFolderPicker({
  hostId,
  folder,
  onChange,
  label = 'Folder',
  testid,
  error,
}: Props): JSX.Element {
  const chats = Object.values(useChatStore((s) => s.chats));
  const hosts = usePresenceStore((s) => s.hosts);
  const { data } = useQuery({ queryKey: ['folders'], queryFn: () => api.folders() });
  const groups = buildFolderGroups({
    registry: data?.hosts ?? [],
    chats: chats.map((c) => ({ chatId: c.chatId, folder: c.folder, hostId: c.hostId })),
    hostNames: Object.fromEntries(
      Object.entries(hosts).map(([id, h]) => [id, h.host?.hostName ?? id]),
    ),
    includeHostId: hostId,
  });
  const projects = groups.find((g) => g.hostId === hostId)?.folders ?? [];
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  useDismissOnClickOff(open, [anchor], () => setOpen(false));

  return (
    <div className="je-field" ref={anchor}>
      <span>{label}</span>
      <div className="je-folder-row">
        {groups.length > 1 ? (
          <select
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
          </select>
        ) : null}
        <button
          type="button"
          className="je-folder-pill"
          data-testid={testid}
          data-host-id={hostId}
          data-folder={folder}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={hostId === ''}
          title={folder || undefined}
          onClick={() => setOpen(!open)}
        >
          {folder ? (
            <>
              <span className="je-folder-name">{folderName(folder)}</span>
              <span className="je-folder-path">{shortHomePath(folder)}</span>
            </>
          ) : (
            <span className="je-folder-name">
              {groups.length === 0 ? 'No hosts connected' : 'Choose a folder…'}
            </span>
          )}
        </button>
      </div>
      {open && hostId !== '' ? (
        <FolderPicker
          key={hostId}
          hostId={hostId}
          projects={projects}
          selected={folder}
          onChoose={(path) => {
            onChange(hostId, path);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
      {error ? <p className="je-error">{error}</p> : null}
    </div>
  );
}
