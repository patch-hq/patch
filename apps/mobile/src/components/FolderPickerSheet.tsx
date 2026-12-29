// The folder picker sheet (spec/15 § Folder picker sheet): one search box over
// ONE list. The list is the chosen host's projects; text starting with `/` or
// `~` turns it into that directory's subfolders; Browse folders… turns it into
// the host's directory tree. Only one of the three shows at a time. With more
// than one host, a single host pill in the header switches whose folders are
// shown. Picking a folder picks its host too.

import React from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Check, ChevronDown, ChevronLeft, Folder, FolderPlus, Search } from 'lucide-react-native';
import {
  completePath,
  filterPathEntries,
  folderName,
  isPathQuery,
  shortHomePath,
  splitPathQuery,
  trimPathQuery,
} from '@patch/wire';
import { useScreenLoad } from '@patch/client';
import { api, ApiError } from '../api/rest';
import { filterRows, type FolderRecent } from '../lib/folderPicker';
import { radii, space, typography, useTheme } from '../lib/theme';
import { usePopover } from './ui/Popover';
import { PressableRow } from './ui/PressableRow';
import { Sheet } from './ui/Sheet';
import { SheetActions, SheetButton } from './ui/SheetActions';
import { SheetHeader } from './ui/SheetHeader';
import { AnchoredMenu } from './AnchoredMenu';
import { EmptyState } from './EmptyState';
import { NotLoaded } from './NotLoaded';

interface PickerHost {
  hostId: string;
  name: string;
  online: boolean;
}

interface Entry {
  name: string;
  path: string;
}

interface Listing {
  dir: string | null;
  parent: string | null;
  entries: Entry[];
}

/** Hidden and system folders are not offered while browsing; typing a path still reaches them. */
const browsable = (e: Entry): boolean => !e.name.startsWith('.') && e.name !== 'Library';

/** A failed listing as the host said it, never an empty list standing in for one. */
const failure = (e: unknown): string => (e as Error).message;

export function FolderPickerSheet({
  visible,
  recents,
  hosts,
  currentHostId,
  onPick,
  onDismiss,
  selected = null,
}: {
  visible: boolean;
  recents: readonly FolderRecent[];
  hosts: readonly PickerHost[];
  /** The host the screen is on now — the sheet opens on it. */
  currentHostId: string | null;
  onPick: (hostId: string, folder: string) => void;
  onDismiss: () => void;
  /** The folder chosen now, ticked in the list. */
  selected?: { hostId: string; folder: string } | null;
}): React.ReactElement {
  const colors = useTheme();
  // Several hosts and none chosen: no host is guessed — the header says so.
  const initialHost = currentHostId ?? (hosts.length === 1 ? hosts[0]!.hostId : null);
  const [hostId, setHostId] = React.useState<string | null>(initialHost);
  const hostPill = usePopover();
  const [query, setQuery] = React.useState('');
  // `undefined` = not browsing; `null` = the host's roots; a string = that directory.
  const [browseDir, setBrowseDir] = React.useState<string | null | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  // The typed path is missing on the host (an explicit 404), so it is offered for creation.
  const [typedMissing, setTypedMissing] = React.useState(false);
  const [newFolder, setNewFolder] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);

  // A reopened sheet never shows the last session's text, host or browse position.
  React.useEffect(() => {
    if (!visible) return;
    setHostId(initialHost);
    setQuery('');
    setBrowseDir(undefined);
    setError(null);
    setNewFolder(null);
  }, [visible, initialHost]);

  const browsing = browseDir !== undefined;
  const pathMode = !browsing && isPathQuery(query);
  const split = pathMode ? splitPathQuery(query.trim()) : null;
  // `null` lists nothing; `undefined` lists the host's roots.
  const listDir = browsing ? (browseDir ?? undefined) : (split?.dir ?? null);

  // Each folder is its own load, so a slow answer for an old keystroke is never shown as the current one's.
  const asking = visible && hostId !== null && listDir !== null;
  const list = useScreenLoad<Listing>(
    asking ? `${hostId}\n${pathMode}\n${listDir ?? ''}` : null,
    async () => {
      try {
        return await api.browseFolders(hostId!, listDir ?? undefined);
      } catch (e) {
        // In path mode a missing parent is not an error to shout about: the
        // Create row below says what will happen.
        if (pathMode && e instanceof ApiError && e.status === 404)
          return { dir: null, parent: null, entries: [] };
        throw e;
      }
    },
  );
  const listing = list.value ?? null;
  const loading = asking && list.view !== 'shown' && list.view !== 'failed';
  React.useEffect(() => setError(null), [visible, hostId, listDir, pathMode]);

  // Does the whole typed path exist? Only an explicit 404 means missing.
  const typed = trimPathQuery(query);
  React.useEffect(() => {
    setTypedMissing(false);
    if (!pathMode || hostId === null || !typed) return;
    let live = true;
    const t = setTimeout(() => {
      api.browseFolders(hostId, typed).then(
        () => undefined,
        (e: unknown) => {
          if (live && e instanceof ApiError && e.status === 404) setTypedMissing(true);
        },
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pathMode, hostId, typed]);

  async function createAt(path: string): Promise<void> {
    if (hostId === null || creating) return;
    setCreating(true);
    setError(null);
    try {
      const made = await api.createFolder(hostId, path);
      onPick(hostId, made.dir ?? path);
    } catch (e) {
      setError(failure(e));
    } finally {
      setCreating(false);
    }
  }

  const hostName = hosts.find((h) => h.hostId === hostId)?.name;
  const rows = hostId === null ? [] : filterRows(recents, pathMode ? '' : query, hostId);
  const suggestions = split && listing ? filterPathEntries(listing.entries, split.partial) : [];
  // The directory being browsed, in the host's own spelling once it has answered.
  const browsedDir = browsing ? (!loading && listing?.dir ? listing.dir : browseDir) : null;
  const errorText = { ...typography.secondary, color: colors.red, padding: space.lg };
  const folderRow = (e: Entry, testID: string, onPress: () => void): React.ReactElement => (
    <PressableRow
      key={e.path}
      testID={testID}
      icon={Folder}
      label={e.name}
      chevron
      onPress={onPress}
    />
  );
  const listState = error ? (
    <Text testID="folder-sheet-error" style={errorText}>
      {error}
    </Text>
  ) : asking && list.view !== 'shown' ? (
    <View testID={list.view === 'failed' ? 'folder-sheet-error' : 'folder-sheet-load'}>
      <NotLoaded view={list.view} error={list.error} onRetry={() => void list.retry()} />
    </View>
  ) : null;

  const header = browsing ? (
    <>
      <Pressable
        testID="folder-sheet-browse-back"
        accessibilityLabel={browsedDir ? 'Up a level' : 'Back to projects'}
        onPress={() => {
          setNewFolder(null);
          if (browsedDir) setBrowseDir(listing?.dir === browsedDir ? listing.parent : null);
          else setBrowseDir(undefined);
        }}
        style={{ alignSelf: 'flex-start', padding: space.xs }}
      >
        <ChevronLeft size={22} color={colors.ink2} />
      </Pressable>
      <SheetHeader
        testID="folder-sheet-breadcrumb"
        title={browsedDir ? folderName(browsedDir) : 'Browse'}
        action={
          browsedDir ? (
            <Pressable
              testID="folder-sheet-new-folder"
              accessibilityLabel="New folder"
              onPress={() => setNewFolder(newFolder === null ? '' : null)}
              style={{ padding: space.xs }}
            >
              <FolderPlus size={20} color={colors.ink2} />
            </Pressable>
          ) : undefined
        }
      />
      {browsedDir ? (
        <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3 }}>
          {shortHomePath(browsedDir)}
        </Text>
      ) : null}
    </>
  ) : (
    <>
      <SheetHeader
        title="Project"
        action={
          hosts.length > 1 ? (
            <Pressable
              ref={hostPill.ref}
              testID="folder-sheet-host"
              accessibilityLabel="Host"
              onPress={hostPill.open}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.xs,
                paddingHorizontal: space.md,
                paddingVertical: space.xs + 2,
                borderRadius: radii.pill,
                borderWidth: 1,
                borderColor: colors.divider,
              }}
            >
              <Text style={{ ...typography.label, color: colors.ink2 }}>
                {hostName ?? 'Choose host'}
              </Text>
              <ChevronDown size={16} color={colors.ink3} />
            </Pressable>
          ) : undefined
        }
      />
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingHorizontal: space.md,
          height: 48,
          borderRadius: radii.radius,
          backgroundColor: colors.paper,
        }}
      >
        <Search size={18} color={colors.ink3} />
        <TextInput
          testID="folder-sheet-search"
          value={query}
          onChangeText={setQuery}
          placeholder="Search or type a path"
          placeholderTextColor={colors.ink3}
          autoCapitalize="none"
          autoCorrect={false}
          style={{ flex: 1, ...typography.body, color: colors.ink, paddingVertical: 0 }}
        />
      </View>
    </>
  );

  let body: React.ReactNode;
  if (hostId === null) {
    body = (
      <Text testID="folder-sheet-error" style={errorText}>
        Choose which host to use.
      </Text>
    );
  } else if (browsing) {
    const entries = (listing?.entries ?? []).filter(browsable);
    body = (
      <>
        {newFolder !== null && browsedDir ? (
          <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
            <TextInput
              testID="folder-sheet-new-folder-name"
              autoFocus
              value={newFolder}
              onChangeText={setNewFolder}
              placeholder="Folder name"
              placeholderTextColor={colors.ink3}
              autoCapitalize="none"
              autoCorrect={false}
              style={{
                flex: 1,
                ...typography.body,
                color: colors.ink,
                paddingHorizontal: space.md,
                height: 44,
                borderRadius: radii.radius,
                backgroundColor: colors.paper,
              }}
            />
            <SheetButton
              primary
              label="Create"
              testID="folder-sheet-new-folder-create"
              disabled={creating || !newFolder.trim()}
              onPress={() => void createAt(`${browsedDir.replace(/\/$/, '')}/${newFolder.trim()}`)}
            />
          </View>
        ) : null}
        {listState ??
          (entries.length === 0 ? (
            <EmptyState
              icon={Folder}
              title={browsedDir ? 'No subfolders here.' : 'Nothing to browse. Type a path instead.'}
            />
          ) : (
            entries.map((e) =>
              folderRow(e, `folder-sheet-browse-entry-${e.name}`, () => {
                setNewFolder(null);
                setBrowseDir(e.path);
              }),
            )
          ))}
      </>
    );
  } else if (pathMode) {
    body = (
      <>
        {typed ? (
          <PressableRow
            testID={typedMissing ? 'folder-sheet-create' : 'folder-sheet-use-typed'}
            icon={typedMissing ? FolderPlus : Check}
            label={`${typedMissing ? 'Create' : 'Use'} ${typed}`}
            disabled={creating}
            onPress={() => (typedMissing ? void createAt(typed) : onPick(hostId, typed))}
          />
        ) : null}
        {listState ??
          suggestions.map((e) =>
            folderRow(e, `folder-sheet-suggestion-${e.name}`, () =>
              setQuery(completePath(split?.dir ?? '/', e.name)),
            ),
          )}
      </>
    );
  } else {
    body = (
      <>
        {rows.length === 0 ? (
          <EmptyState
            testID="folder-sheet-empty"
            icon={Folder}
            title={query.trim() ? 'No matching projects' : 'No recent projects'}
          />
        ) : (
          rows.map((r) => (
            <PressableRow
              key={`${r.hostId}\u0000${r.folder}`}
              testID={`folder-sheet-row-${r.folder}`}
              icon={Folder}
              label={r.name}
              detail={r.shortPath}
              current={selected?.hostId === r.hostId && selected.folder === r.folder}
              onPress={() => onPick(r.hostId, r.folder)}
            />
          ))
        )}
        <PressableRow
          testID="folder-sheet-browse"
          icon={Search}
          label="Browse folders…"
          chevron
          onPress={() => setBrowseDir(null)}
        />
      </>
    );
  }

  return (
    <Sheet testID="folder-sheet" onClose={onDismiss} visible={visible} scroll={false} fill>
      <View
        testID={browsing ? 'folder-sheet-browser' : undefined}
        style={{ flex: 1, gap: space.sm }}
      >
        {header}
        <ScrollView testID="folder-sheet-list" keyboardShouldPersistTaps="handled">
          {body}
        </ScrollView>
        {browsing && browsedDir && hostId !== null && !loading ? (
          <SheetActions>
            <SheetButton
              primary
              label={`Use ${folderName(browsedDir)}`}
              testID="folder-sheet-use-folder"
              onPress={() => onPick(hostId, browsedDir)}
            />
          </SheetActions>
        ) : null}
      </View>
      <AnchoredMenu
        of={hostPill}
        items={hosts.map((h) => ({
          id: h.hostId,
          testID: `folder-sheet-host-${h.hostId}`,
          label: h.name,
          detail: h.online ? undefined : 'Offline',
          selected: h.hostId === hostId,
        }))}
        onSelect={(id) => {
          setHostId(id);
          setQuery('');
        }}
      />
    </Sheet>
  );
}
