import { useEffect, useMemo, useState, type JSX } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorCopy, folderName } from '@patch/wire';
import { api, ApiError } from '../../api/rest.js';
import { isPlainEnter } from '../../lib/submitChord.js';
import { useUiStore } from '../../stores/uiStore.js';
import { BrowseError, isBrowsableFolder, isStillOpening } from './BrowseError.js';
import type { FolderChoice } from './useFolderChoice.js';

interface FolderPopupProps {
  choice: FolderChoice;
  /** Take a folder from the lists, the browser or a freshly created one, and close. */
  onChoose: (path: string) => void;
  onClose: () => void;
}

/** The full project list, the host's directory tree, and a field that is both search and path. */
export function FolderPopup({ choice, onChoose, onClose }: FolderPopupProps): JSX.Element {
  const { folder, pickerHostId } = choice;
  const pushError = useUiStore((s) => s.pushError);
  const queryClient = useQueryClient();
  // `null` is the roots view (the host's browsable roots).
  const [browseDir, setBrowseDir] = useState<string | null>(null);
  const {
    data: browse,
    isLoading: browseLoading,
    error: browseErr,
  } = useQuery({
    queryKey: ['folders-browse', pickerHostId, browseDir],
    queryFn: () => api.browseFolders(pickerHostId as string, browseDir ?? undefined),
    enabled: pickerHostId !== null,
    retry: (n, err) => !isStillOpening(err) && n < 1,
    refetchInterval: (q) => (isStillOpening(q.state.error) ? 1_500 : false),
  });

  // While the field's text is not itself one of the options, only the recents containing it are listed.
  const shownFolderIdx = useMemo(() => {
    const q = folder.trim().toLowerCase();
    const idx = choice.folderOptions.map((_, i) => i);
    if (!q || choice.folderOptions.includes(folder)) return idx;
    return idx.filter((i) => (choice.folderOptions[i] as string).toLowerCase().includes(q));
  }, [folder, choice.folderOptions]);

  // Does the typed path exist on the host? Only an explicit 404 means missing.
  const typedPath = folder.trim();
  const [debouncedTyped, setDebouncedTyped] = useState(typedPath);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedTyped(typedPath), 250);
    return () => clearTimeout(t);
  }, [typedPath]);
  const typedIsPath = debouncedTyped.startsWith('/') || debouncedTyped.startsWith('~');
  const { error: typedErr } = useQuery({
    queryKey: ['folder-exists', pickerHostId, debouncedTyped],
    queryFn: () => api.browseFolders(pickerHostId as string, debouncedTyped),
    enabled: pickerHostId !== null && typedIsPath && !choice.folderOptions.includes(debouncedTyped),
    retry: false,
    staleTime: 0,
  });
  const typedMissing =
    typedPath === debouncedTyped &&
    typedErr instanceof ApiError &&
    typedErr.status === 404 &&
    typedIsPath;
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  async function createFolderAt(path: string): Promise<void> {
    if (pickerHostId === null || creatingFolder) return;
    setCreatingFolder(true);
    try {
      const made = await api.createFolder(pickerHostId, path);
      await queryClient.invalidateQueries({ queryKey: ['folders-browse'] });
      await queryClient.invalidateQueries({ queryKey: ['folder-exists'] });
      onChoose(made.dir ?? path);
    } catch (err) {
      pushError(errorCopy.title('folderNotCreated'), { detail: (err as Error).message });
    } finally {
      setCreatingFolder(false);
    }
  }

  return (
    <div className="folder-popup" data-testid="folder-popup" role="listbox">
      {/* One field for both jobs: type to narrow the recents below, or
                type any absolute path the daemon can reach and press Enter. */}
      <input
        type="text"
        className="folder-input"
        data-testid="new-chat-folder"
        placeholder="Search projects or type a path"
        aria-label="folder"
        value={choice.folder}
        onChange={(e) => choice.typeFolder(e.target.value)}
        onKeyDown={(e) => {
          if (isPlainEnter(e)) {
            e.preventDefault();
            onClose();
          }
        }}
      />
      {typedMissing ? (
        <button
          type="button"
          className="folder-create"
          data-testid="folder-create"
          disabled={creatingFolder}
          onClick={() => void createFolderAt(typedPath)}
        >
          Create “{typedPath}”
        </button>
      ) : null}
      <div className="folder-popup-body" data-testid="folder-popup-body">
        {/* RECENT — configured + recently-used folders. These are
                    shortcuts: one tap SELECTS the folder and closes the picker
                    ("start here"). Each row shows the folder NAME (bold) as the
                    primary label; the full path is muted secondary text, never
                    the primary (spec/14 § Sidebar §8). No chevron — a recent row
                    is a destination, not a drill target. */}
        <section className="folder-section">
          <p className="folder-section-head">Recent projects</p>
          {choice.folderOptions.length === 0 ? (
            /* H3 (desktop review): a proper empty state when there are no
                       recent folders — a short prompt pointing at Browse. */
            <div className="folder-recent-empty" data-testid="folder-recent-empty">
              <p className="folder-recent-empty-title">No recent projects</p>
            </div>
          ) : shownFolderIdx.length === 0 ? (
            <p className="folder-popup-empty muted" data-testid="folder-recent-nomatch">
              No match. Press Enter to use this path.
            </p>
          ) : (
            <ul className="folder-popup-list">
              {shownFolderIdx.map((i) => {
                const f = choice.folderOptions[i] as string;
                return (
                  <li key={f}>
                    <button
                      type="button"
                      className={`folder-option ${f === choice.folder ? 'selected' : ''}`}
                      data-testid={`folder-option-${f}`}
                      role="option"
                      aria-selected={f === choice.folder}
                      title={f}
                      onClick={() => onChoose(f)}
                    >
                      <span className="folder-option-text">
                        <span className="folder-option-name">{folderName(f)}</span>
                        {/* The extra path line shows ONLY when this option's
                                  basename collides with another's — then the
                                  disambiguating label (…/parent/name) is the extra
                                  the user needs. Unique names stand alone. */}
                        {choice.folderOptionLabels[i] !== folderName(f) ? (
                          <span className="folder-option-path mono">
                            {choice.folderOptionLabels[i]}
                          </span>
                        ) : null}
                      </span>
                      {f === choice.folder ? (
                        <span className="folder-option-check" aria-hidden>
                          ✓
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {/* BROWSE (spec/04 § Browsing): drill into the daemon's directory
                        tree. Entry rows carry a chevron — clicking DRILLS IN (opens
                        subfolders), it does NOT select. Selecting the folder you're
                        currently looking at is a separate, clearly-labelled accent
                        action ("Use this folder") below the list. Distinct
                        affordances so drill vs select never read the same. */}
        <section className="folder-section folder-browser" data-testid="folder-browser">
          <div className="folder-browser-bar">
            <p className="folder-section-head">Browse</p>
            {browse?.dir ? (
              <button
                type="button"
                className="folder-browser-up"
                data-testid="folder-browser-up"
                onClick={() => setBrowseDir(browse.parent)}
              >
                ↑ Up
              </button>
            ) : null}
          </div>
          {/* Breadcrumb — current folder NAME as the primary label; the
                          full absolute path is muted secondary text (spec/14 §8).
                          ONLY once drilled in: at the roots view there is no current
                          directory, and a synthetic "Projects" crumb under the
                          "Browse" heading is a stray line of text — not clickable
                          like the rows beneath it, not a heading, and saying nothing
                          the heading doesn't already say. */}
          {browse?.dir ? (
            <span className="folder-browser-crumb" data-testid="folder-browser-crumb">
              <span className="folder-browser-crumb-name">{folderName(browse.dir)}</span>
            </span>
          ) : null}
          {browseLoading ? (
            <p className="folder-popup-empty muted">Loading…</p>
          ) : browseErr ? (
            <BrowseError err={browseErr} />
          ) : (browse?.entries?.length ?? 0) === 0 ? (
            // Two different emptinesses, and conflating them stalls people:
            // AT THE ROOTS VIEW (no `dir`), nothing to browse means this
            // host has no project folders registered at all — "No
            // subfolders here" blames the wrong thing and offers no way
            // out. Drilled INTO a folder, it really is an empty folder.
            browse?.dir ? (
              <p className="folder-popup-empty muted">No subfolders here.</p>
            ) : (
              <p className="folder-popup-empty muted" data-testid="folder-browser-no-roots">
                Nothing here. Type a path below to open any folder on this host.
              </p>
            )
          ) : (
            <ul className="folder-browser-list">
              {browse?.entries.filter(isBrowsableFolder).map((e) => (
                <li key={e.path}>
                  <button
                    type="button"
                    className="folder-browser-entry"
                    data-testid={`folder-browser-entry-${e.name}`}
                    onClick={() => setBrowseDir(e.path)}
                  >
                    <span className="folder-browser-entry-name">{e.name}</span>
                    <span className="folder-browser-entry-chevron" aria-hidden>
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {browse?.dir ? (
        <div className="folder-popup-footer" data-testid="folder-popup-footer">
          {/* SELECT the currently-browsed directory (distinct from the
                          drill rows above). Absent at the roots view — you can't open
                          a chat in the synthetic "Projects" root. */}
          {browse?.dir ? (
            newFolderName === null ? (
              <button
                type="button"
                className="folder-browser-new"
                data-testid="folder-browser-new"
                onClick={() => setNewFolderName('')}
              >
                New folder
              </button>
            ) : (
              <form
                className="folder-browser-newform"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = newFolderName.trim();
                  if (name && browse.dir)
                    void createFolderAt(`${browse.dir.replace(/\/$/, '')}/${name}`);
                }}
              >
                <input
                  type="text"
                  className="folder-input"
                  data-testid="folder-browser-new-name"
                  aria-label="new folder name"
                  placeholder="Folder name"
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                />
                <button
                  type="submit"
                  className="folder-browser-new"
                  data-testid="folder-browser-new-create"
                  disabled={creatingFolder || !newFolderName.trim()}
                >
                  Create
                </button>
              </form>
            )
          ) : null}
          {browse?.dir ? (
            <button
              type="button"
              className="folder-browser-use"
              data-testid="folder-browser-use"
              onClick={() => onChoose(browse.dir as string)}
            >
              Use “{folderName(browse.dir)}”
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
