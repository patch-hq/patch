import { useEffect, useMemo, useState, type JSX, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Check, Folder, FolderPlus, Search } from 'lucide-react';
import {
  completePath,
  errorCopy,
  filterPathEntries,
  folderMatches,
  folderName,
  isPathQuery,
  shortHomePath,
  splitPathQuery,
  trimPathQuery,
} from '@patch/wire';
import { api, ApiError } from '../api/rest.js';
import { isPlainEnter } from '../lib/submitChord.js';
import { useQueryView } from '../lib/useQueryView.js';
import { useUiStore } from '../stores/uiStore.js';
import { BrowseError, isBrowsableFolder, isStillOpening } from './BrowseError.js';
import { LoadState } from './LoadState.js';

interface FolderPickerProps {
  /** The host whose folders are listed, typed and browsed; null when none can be used. */
  hostId: string | null;
  /** The host's projects, in the order to list them. */
  projects: readonly string[];
  /** The folder chosen now, ticked in the list. */
  selected: string;
  /** Take a folder from the list, the browser or a freshly created one, and close. */
  onChoose: (path: string) => void;
  onClose: () => void;
  /** The search box's opening text: empty, or a typed path the host was found to lack. */
  initialQuery?: string;
}

/**
 * The folder picker (spec/14 § New-chat setup row → folder picker), used
 * wherever a folder on a host is chosen: one search
 * box over ONE list. The list is the host's projects; text that starts with `/`
 * or `~` turns it into that directory's subfolders; Browse folders… turns it
 * into the host's directory tree. Only one of the three shows at a time.
 */
export function FolderPicker({
  hostId: pickerHostId,
  projects,
  selected,
  onChoose,
  onClose,
  initialQuery = '',
}: FolderPickerProps): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const queryClient = useQueryClient();
  const [query, setQuery] = useState(initialQuery);
  // `undefined` = not browsing; `null` = the host's roots; a string = that directory.
  const [browseDir, setBrowseDir] = useState<string | null | undefined>(undefined);
  const browsing = browseDir !== undefined;
  const pathMode = !browsing && isPathQuery(query);

  // ---- the project list ----
  const shown = useMemo(
    () => projects.filter((f) => folderMatches(f, pathMode ? '' : query)),
    [projects, query, pathMode],
  );

  // ---- path mode: list the typed directory, check the typed path ----
  const typed = trimPathQuery(query);
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 200);
    return () => clearTimeout(t);
  }, [query]);
  const settled = debounced === query;
  const split = pathMode ? splitPathQuery(debounced.trim()) : null;
  const listing = useQuery({
    queryKey: ['folders-browse', pickerHostId, split?.dir ?? null],
    queryFn: () => api.browseFolders(pickerHostId as string, split?.dir),
    enabled: pickerHostId !== null && split !== null,
    retry: false,
  });
  const listingView = useQueryView(listing, ['folders-browse', pickerHostId, split?.dir ?? null]);
  const typedCheck = useQuery({
    queryKey: ['folder-exists', pickerHostId, trimPathQuery(debounced)],
    queryFn: () => api.browseFolders(pickerHostId as string, trimPathQuery(debounced)),
    enabled: pickerHostId !== null && pathMode,
    retry: false,
    staleTime: 0,
  });
  const typedMissing =
    settled && pathMode && typedCheck.error instanceof ApiError && typedCheck.error.status === 404;
  const suggestions =
    split && listing.data ? filterPathEntries(listing.data.entries, split.partial) : [];

  // ---- browse mode ----
  const browse = useQuery({
    queryKey: ['folders-browse', pickerHostId, browseDir ?? null],
    queryFn: () => api.browseFolders(pickerHostId as string, browseDir ?? undefined),
    enabled: pickerHostId !== null && browsing,
    retry: (n, err) => !isStillOpening(err) && n < 1,
    refetchInterval: (q) => (isStillOpening(q.state.error) ? 1_500 : false),
  });
  const browseView = useQueryView(browse, ['folders-browse', pickerHostId, browseDir ?? null]);
  const browsedDir = browsing ? (browse.data?.dir ?? null) : null;
  const [newFolderName, setNewFolderName] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  async function createAt(path: string): Promise<void> {
    if (pickerHostId === null || creating) return;
    setCreating(true);
    try {
      const made = await api.createFolder(pickerHostId, path);
      await queryClient.invalidateQueries({ queryKey: ['folders-browse'] });
      await queryClient.invalidateQueries({ queryKey: ['folder-exists'] });
      onChoose(made.dir ?? path);
    } catch (err) {
      pushError(errorCopy.title('folderNotCreated'), { detail: err as Error });
    } finally {
      setCreating(false);
    }
  }

  /** Use the typed path, or create it when the host has said it is missing. A path the host cannot open is refused on send. */
  function chooseTyped(): void {
    if (typedMissing) void createAt(typed);
    else onChoose(typed);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (!isPlainEnter(e)) return;
    e.preventDefault();
    if (pathMode) {
      if (typed) chooseTyped();
    } else if (shown[0] !== undefined) {
      onChoose(shown[0]);
    }
  }

  if (browsing) {
    const atRoots = browse.data !== undefined && !browse.data.dir;
    const entries = browse.data?.entries.filter(isBrowsableFolder) ?? [];
    return (
      <div
        className="folder-popup"
        data-testid="folder-popup"
        role="dialog"
        aria-label="Choose a folder"
      >
        <div className="fp-crumb" data-testid="folder-browser-crumb">
          <button
            type="button"
            className="icon-btn fp-icon-btn"
            data-testid="folder-browser-back"
            aria-label={atRoots ? 'Back to projects' : 'Up a level'}
            onClick={() => {
              setNewFolderName(null);
              if (atRoots || !browse.data?.dir) setBrowseDir(undefined);
              else setBrowseDir(browse.data.parent);
            }}
          >
            <ChevronLeft size={18} aria-hidden />
          </button>
          {/* Named from the directory asked for, so the header never flicks back to
              Browse while the next listing loads. */}
          <span className="fp-text">
            <span className="fp-name">{browseDir ? folderName(browseDir) : 'Browse'}</span>
            {browseDir ? <span className="fp-path">{shortHomePath(browseDir)}</span> : null}
          </span>
          {browsedDir ? (
            <button
              type="button"
              className="icon-btn fp-icon-btn"
              data-testid="folder-browser-new"
              aria-label="New folder"
              title="New folder"
              onClick={() => setNewFolderName(newFolderName === null ? '' : null)}
            >
              <FolderPlus size={18} aria-hidden />
            </button>
          ) : null}
        </div>
        {newFolderName !== null && browsedDir ? (
          <form
            className="fp-newform"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newFolderName.trim();
              if (name) void createAt(`${browsedDir.replace(/\/$/, '')}/${name}`);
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
              className="fp-secondary"
              data-testid="folder-browser-new-create"
              disabled={creating || !newFolderName.trim()}
            >
              Create
            </button>
          </form>
        ) : null}
        <div className="folder-popup-body" data-testid="folder-popup-body">
          {browse.error && browseView.view !== 'waiting' ? (
            <BrowseError err={browse.error} onRetry={browseView.retry} />
          ) : browseView.view !== 'shown' ? (
            <LoadState view={browseView.view} failed={{ text: '' }} onRetry={browseView.retry} />
          ) : entries.length === 0 ? (
            browsedDir ? (
              <p className="folder-popup-empty">No subfolders here.</p>
            ) : (
              <p className="folder-popup-empty" data-testid="folder-browser-no-roots">
                Nothing to browse on this host. Type a path instead.
              </p>
            )
          ) : (
            entries.map((e) => (
              <button
                key={e.path}
                type="button"
                className="fp-row"
                data-testid={`folder-browser-entry-${e.name}`}
                onClick={() => {
                  setNewFolderName(null);
                  setBrowseDir(e.path);
                }}
              >
                <Folder size={16} className="fp-ico" aria-hidden />
                <span className="fp-text">
                  <span className="fp-name">{e.name}</span>
                </span>
                <ChevronRight size={16} className="fp-chev" aria-hidden />
              </button>
            ))
          )}
        </div>
        {browsedDir ? (
          <div className="folder-popup-footer" data-testid="folder-popup-footer">
            <button
              type="button"
              className="fp-primary"
              data-testid="folder-browser-use"
              onClick={() => onChoose(browsedDir)}
            >
              Use {folderName(browsedDir)}
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="folder-popup"
      data-testid="folder-popup"
      role="dialog"
      aria-label="Choose a folder"
    >
      <input
        type="text"
        className="folder-input"
        data-testid="folder-picker-search"
        placeholder="Search or type a path"
        aria-label="Search projects or type a path"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="folder-popup-body" data-testid="folder-popup-body" role="listbox">
        {pathMode ? (
          <>
            {typed ? (
              <button
                type="button"
                className="fp-row fp-action"
                data-testid={typedMissing ? 'folder-create' : 'folder-use-typed'}
                disabled={creating || pickerHostId === null}
                onClick={chooseTyped}
              >
                {typedMissing ? (
                  <FolderPlus size={16} className="fp-ico" aria-hidden />
                ) : (
                  <Check size={16} className="fp-ico" aria-hidden />
                )}
                <span className="fp-text">
                  <span className="fp-name">
                    {typedMissing ? 'Create' : 'Use'} {typed}
                  </span>
                </span>
              </button>
            ) : null}
            {listing.error &&
            !(listing.error instanceof ApiError && listing.error.status === 404) ? (
              <BrowseError err={listing.error} onRetry={listingView.retry} />
            ) : split !== null && listingView.view !== 'shown' && listingView.view !== 'failed' ? (
              <LoadState
                view={listingView.view}
                failed={{ text: '' }}
                onRetry={listingView.retry}
              />
            ) : (
              suggestions.filter(isBrowsableFolder).map((e) => (
                <button
                  key={e.path}
                  type="button"
                  className="fp-row"
                  data-testid={`folder-suggestion-${e.name}`}
                  onClick={() => setQuery(completePath(split?.dir ?? '/', e.name))}
                >
                  <Folder size={16} className="fp-ico" aria-hidden />
                  <span className="fp-text">
                    <span className="fp-name">{e.name}</span>
                  </span>
                  <ChevronRight size={16} className="fp-chev" aria-hidden />
                </button>
              ))
            )}
          </>
        ) : (
          <>
            {projects.length === 0 ? (
              <p className="folder-popup-empty" data-testid="folder-recent-empty">
                No recent projects
              </p>
            ) : shown.length === 0 ? (
              <p className="folder-popup-empty" data-testid="folder-recent-nomatch">
                No matching projects
              </p>
            ) : (
              shown.map((f) => {
                const on = f === selected;
                return (
                  <button
                    key={f}
                    type="button"
                    className={`fp-row${on ? ' selected' : ''}`}
                    data-testid={`folder-option-${f}`}
                    role="option"
                    aria-selected={on}
                    title={f}
                    onClick={() => onChoose(f)}
                  >
                    <Folder size={16} className="fp-ico" aria-hidden />
                    <span className="fp-text">
                      <span className="fp-name">{folderName(f)}</span>
                      <span className="fp-path">{shortHomePath(f)}</span>
                    </span>
                    {on ? <Check size={16} className="fp-tick" aria-hidden /> : null}
                  </button>
                );
              })
            )}
            <button
              type="button"
              className="fp-row fp-action fp-browse"
              data-testid="folder-browse"
              disabled={pickerHostId === null}
              onClick={() => setBrowseDir(null)}
            >
              <Search size={16} className="fp-ico" aria-hidden />
              <span className="fp-text">
                <span className="fp-name">Browse folders…</span>
              </span>
              <ChevronRight size={16} className="fp-chev" aria-hidden />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
