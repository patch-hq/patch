import { useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../api/rest.js';
import { useChatStore } from '../../../stores/chatStore.js';
import { usePresenceStore } from '../../../stores/presenceStore.js';
import {
  BROWSE_FOLDER,
  CUSTOM_FOLDER,
  buildFolderGroups,
  folderChoiceValue,
  parseFolderChoice,
} from './pickers.js';

interface Props {
  hostId: string;
  folder: string;
  /** A folder means nothing without its host, so they change together. */
  onChange(hostId: string, folder: string): void;
  label?: string;
  testid: string;
  error?: string | undefined;
}

/** One select over every host's folders, plus browse and custom path for the host chosen. */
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
  const [mode, setMode] = useState<'browse' | 'custom' | null>(null);
  const [browseDir, setBrowseDir] = useState<string | null>(null);
  const listed = groups.find((g) => g.hostId === hostId)?.folders ?? [];
  const adHoc = mode === 'custom' || (mode === null && folder !== '' && !listed.includes(folder));

  const browse = useQuery({
    queryKey: ['folders-browse', hostId, 'tree', browseDir],
    queryFn: () => api.browseFolders(hostId, browseDir ?? undefined),
    enabled: mode === 'browse' && hostId !== '',
    retry: false,
  });
  const customDir = folder.startsWith('/') ? folder.slice(0, folder.lastIndexOf('/') + 1) : '';
  const suggestions = useQuery({
    queryKey: ['folders-browse', hostId, customDir],
    queryFn: () => api.browseFolders(hostId, customDir),
    enabled: adHoc && hostId !== '' && customDir !== '',
    retry: false,
  });

  const selected =
    hostId === ''
      ? ''
      : folderChoiceValue(
          hostId,
          mode === 'browse' ? BROWSE_FOLDER : adHoc ? CUSTOM_FOLDER : folder,
        );

  const pick = (value: string): void => {
    const picked = parseFolderChoice(value);
    if (!picked) return;
    setBrowseDir(null);
    if (picked.folder === BROWSE_FOLDER) {
      setMode('browse');
      onChange(picked.hostId, picked.hostId === hostId ? folder : '');
    } else if (picked.folder === CUSTOM_FOLDER) {
      setMode('custom');
      onChange(picked.hostId, '');
    } else {
      setMode(null);
      onChange(picked.hostId, picked.folder);
    }
  };

  return (
    <div className="je-field">
      <label>
        <span>{label}</span>
        <select value={selected} onChange={(e) => pick(e.target.value)} data-testid={testid}>
          {hostId === '' || (folder === '' && mode === null) ? (
            <option value="" disabled>
              {groups.length === 0 ? 'No hosts connected' : 'Select a folder…'}
            </option>
          ) : null}
          {groups.map((g) => (
            <optgroup key={g.hostId} label={g.label}>
              {g.folders.map((f) => (
                <option key={f} value={folderChoiceValue(g.hostId, f)}>
                  {f} · {g.label}
                </option>
              ))}
              <option value={folderChoiceValue(g.hostId, BROWSE_FOLDER)}>Browse…</option>
              <option value={folderChoiceValue(g.hostId, CUSTOM_FOLDER)}>Custom path…</option>
            </optgroup>
          ))}
        </select>
      </label>
      {mode === 'browse' ? (
        <div className="je-browser" data-testid={`${testid}-browser`}>
          <div className="je-browser-dir">
            {browse.data?.dir ? (
              <button
                type="button"
                className="link-btn"
                data-testid={`${testid}-up`}
                onClick={() => {
                  const parent = browse.data.parent;
                  setBrowseDir(parent);
                  if (parent) onChange(hostId, parent);
                }}
              >
                Up
              </button>
            ) : null}
            <span className="mono">{folder}</span>
          </div>
          {browse.isLoading ? (
            <p>Loading…</p>
          ) : browse.error ? (
            <p className="error" data-testid={`${testid}-browser-error`}>
              {(browse.error as Error).message}
            </p>
          ) : (
            <ul data-testid={`${testid}-list`}>
              {(browse.data?.entries ?? []).map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    data-testid={`${testid}-entry`}
                    onClick={() => {
                      setBrowseDir(entry.path);
                      onChange(hostId, entry.path);
                    }}
                  >
                    {entry.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {adHoc ? (
        <>
          <input
            value={folder}
            onChange={(e) => onChange(hostId, e.target.value)}
            data-testid={`${testid}-custom`}
            placeholder="/path/to/folder"
            aria-label="Custom folder path"
            list={`${testid}-suggestions`}
          />
          <datalist id={`${testid}-suggestions`}>
            {(suggestions.data?.entries ?? []).map((e) => (
              <option key={e.path} value={e.path} />
            ))}
          </datalist>
        </>
      ) : null}
      {error ? <p className="je-error">{error}</p> : null}
    </div>
  );
}
