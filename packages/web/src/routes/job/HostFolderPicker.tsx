import { useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import type { SectionProps } from './jobForm.js';
import {
  BROWSE_FOLDER,
  CUSTOM_FOLDER,
  buildFolderGroups,
  folderChoiceValue,
  parseFolderChoice,
} from './pickers.js';

/** The host and folder a chat-creating action runs in; a folder means nothing without its host. */
export function HostFolderPicker({ form, setForm }: SectionProps): JSX.Element {
  const chatList = Object.values(useChatStore((s) => s.chats));
  const hosts = usePresenceStore((s) => s.hosts);
  const { data: folderData } = useQuery({ queryKey: ['folders'], queryFn: () => api.folders() });
  const folderGroups = buildFolderGroups({
    registry: folderData?.hosts ?? [],
    chats: chatList.map((c) => ({ chatId: c.chatId, folder: c.folder, hostId: c.hostId })),
    hostNames: Object.fromEntries(
      Object.entries(hosts).map(([id, h]) => [id, h.host?.hostName ?? id]),
    ),
    includeHostId: form.spawnHostId,
  });
  const foldersOnChosenHost =
    folderGroups.find((g) => g.hostId === form.spawnHostId)?.folders ?? [];
  const [folderCustom, setFolderCustom] = useState(false);
  const [folderBrowse, setFolderBrowse] = useState(false);
  const [browseDir, setBrowseDir] = useState<string | null>(null);
  const folderIsAdHoc =
    folderCustom ||
    (!folderBrowse && form.spawnFolder !== '' && !foldersOnChosenHost.includes(form.spawnFolder));
  const {
    data: browseListing,
    isLoading: browseLoading,
    error: browseError,
  } = useQuery({
    queryKey: ['folders-browse', form.spawnHostId, 'tree', browseDir],
    queryFn: () => api.browseFolders(form.spawnHostId, browseDir ?? undefined),
    enabled: folderBrowse && form.spawnHostId !== '',
    retry: false,
  });
  const customDir = form.spawnFolder.startsWith('/')
    ? form.spawnFolder.slice(0, form.spawnFolder.lastIndexOf('/') + 1)
    : '';
  const { data: customBrowse } = useQuery({
    queryKey: ['folders-browse', form.spawnHostId, customDir],
    queryFn: () => api.browseFolders(form.spawnHostId, customDir),
    enabled: folderIsAdHoc && form.spawnHostId !== '' && customDir !== '',
    retry: false,
  });
  return (
    <>
      <label>
        Host
        <select
          value={form.spawnHostId}
          onChange={(e) => {
            // Choosing a host clears the folder: a path means
            // nothing without the host it is on (spec/08 § Action).
            setFolderCustom(false);
            setFolderBrowse(false);
            setBrowseDir(null);
            setForm((f) => ({ ...f, spawnHostId: e.target.value, spawnFolder: '' }));
          }}
          data-testid="job-spawn-host-select"
        >
          <option value="" disabled>
            {folderGroups.length === 0 ? 'No hosts connected' : 'Select a host…'}
          </option>
          {folderGroups.map((g) => (
            <option key={g.hostId} value={g.hostId}>
              {g.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Folder
        <select
          disabled={form.spawnHostId === ''}
          value={
            form.spawnHostId === ''
              ? ''
              : folderBrowse
                ? folderChoiceValue(form.spawnHostId, BROWSE_FOLDER)
                : form.spawnFolder === '' && !folderCustom
                  ? ''
                  : folderChoiceValue(
                      form.spawnHostId,
                      folderIsAdHoc ? CUSTOM_FOLDER : form.spawnFolder,
                    )
          }
          onChange={(e) => {
            const picked = parseFolderChoice(e.target.value);
            if (!picked) return;
            if (picked.folder === BROWSE_FOLDER) {
              setFolderCustom(false);
              setFolderBrowse(true);
              setBrowseDir(null);
              setForm((f) => ({ ...f, spawnHostId: picked.hostId }));
            } else if (picked.folder === CUSTOM_FOLDER) {
              setFolderBrowse(false);
              setFolderCustom(true);
              setForm((f) => ({ ...f, spawnHostId: picked.hostId, spawnFolder: '' }));
            } else {
              setFolderBrowse(false);
              setFolderCustom(false);
              setForm((f) => ({
                ...f,
                spawnHostId: picked.hostId,
                spawnFolder: picked.folder,
              }));
            }
          }}
          data-testid="job-spawn-folder"
        >
          {form.spawnHostId === '' ||
          (form.spawnFolder === '' && !folderCustom && !folderBrowse) ? (
            <option value="" disabled>
              {form.spawnHostId === '' ? 'Select a host first' : 'Select a folder…'}
            </option>
          ) : null}
          {folderGroups
            .filter((g) => g.hostId === form.spawnHostId)
            .map((g) => (
              <optgroup key={g.hostId} label={g.label}>
                {g.folders.map((f) => (
                  <option key={f} value={folderChoiceValue(g.hostId, f)}>
                    {f}
                  </option>
                ))}
                <option value={folderChoiceValue(g.hostId, BROWSE_FOLDER)}>
                  Browse {g.label}…
                </option>
                <option value={folderChoiceValue(g.hostId, CUSTOM_FOLDER)}>
                  Custom path on {g.label}…
                </option>
              </optgroup>
            ))}
        </select>
        <p className="field-hint" data-testid="job-spawn-host">
          {form.spawnHostId
            ? `Runs on ${folderGroups.find((g) => g.hostId === form.spawnHostId)?.label ?? form.spawnHostId}`
            : 'No host chosen. Pick the host the folder lives on.'}
        </p>
        {folderBrowse ? (
          <div className="folder-browser" data-testid="job-folder-browser">
            {browseListing?.dir ? (
              <p className="field-hint mono" data-testid="job-folder-browser-dir">
                {browseListing.dir}
              </p>
            ) : null}
            {browseListing?.dir ? (
              <button
                type="button"
                data-testid="job-folder-browser-up"
                onClick={() => {
                  const parent = browseListing.parent;
                  setBrowseDir(parent);
                  if (parent) setForm((f) => ({ ...f, spawnFolder: parent }));
                }}
              >
                Up
              </button>
            ) : null}
            {browseLoading ? (
              <p className="field-hint">Loading…</p>
            ) : browseError ? (
              <p className="error" data-testid="job-folder-browser-error">
                {(browseError as Error).message}
              </p>
            ) : (browseListing?.entries.length ?? 0) === 0 ? (
              <p className="field-hint">No subfolders.</p>
            ) : (
              <ul data-testid="job-folder-browser-list">
                {browseListing?.entries.map((entry) => (
                  <li key={entry.path}>
                    <button
                      type="button"
                      data-testid="job-folder-browser-entry"
                      onClick={() => {
                        setBrowseDir(entry.path);
                        setForm((f) => ({ ...f, spawnFolder: entry.path }));
                      }}
                    >
                      {entry.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="field-hint" data-testid="job-folder-browser-chosen">
              {form.spawnFolder ? `Selected: ${form.spawnFolder}` : 'Pick a folder.'}
            </p>
          </div>
        ) : null}
        {folderIsAdHoc ? (
          <input
            value={form.spawnFolder}
            onChange={(e) => {
              const next = e.target.value;
              setForm((f) => ({ ...f, spawnFolder: next }));
            }}
            data-testid="job-spawn-folder-custom"
            placeholder="/home/tom/projects/example"
            aria-label="custom folder path"
            list="job-spawn-folder-suggestions"
          />
        ) : null}
        {folderIsAdHoc ? (
          <datalist id="job-spawn-folder-suggestions" data-testid="job-spawn-folder-suggestions">
            {(customBrowse?.entries ?? []).map((e) => (
              <option key={e.path} value={e.path} />
            ))}
          </datalist>
        ) : null}
      </label>
    </>
  );
}
