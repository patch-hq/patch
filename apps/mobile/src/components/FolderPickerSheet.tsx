// The folder picker sheet (spec/15 § Folder picker sheet): one search box over
// ONE list. The list is the chosen host's projects; text starting with `/` or
// `~` turns it into that directory's subfolders; Browse folders… turns it into
// the host's directory tree. Only one of the three shows at a time. With more
// than one host, a single host pill in the header switches whose folders are
// shown. Picking a folder picks its host too.

import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderPlus,
  Search,
} from 'lucide-react-native';
import {
  completePath,
  filterPathEntries,
  folderName,
  isPathQuery,
  shortHomePath,
  splitPathQuery,
  trimPathQuery,
} from '@patch/wire';
import { api, ApiError } from '../api/rest';
import { filterRows, type FolderRecent } from '../lib/folderPicker';
import { fixed, radii, space, typography, useTheme } from '../lib/theme';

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
  const insets = useSafeAreaInsets();
  // Several hosts and none chosen: no host is guessed — the header says so.
  const initialHost = currentHostId ?? (hosts.length === 1 ? hosts[0]!.hostId : null);
  const [hostId, setHostId] = React.useState<string | null>(initialHost);
  const [hostMenu, setHostMenu] = React.useState(false);
  const [query, setQuery] = React.useState('');
  // `undefined` = not browsing; `null` = the host's roots; a string = that directory.
  const [browseDir, setBrowseDir] = React.useState<string | null | undefined>(undefined);
  const [listing, setListing] = React.useState<Listing | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The typed path is missing on the host (an explicit 404), so it is offered for creation.
  const [typedMissing, setTypedMissing] = React.useState(false);
  const [newFolder, setNewFolder] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);

  // A reopened sheet never shows the last session's text, host or browse position.
  React.useEffect(() => {
    if (!visible) return;
    setHostId(initialHost);
    setHostMenu(false);
    setQuery('');
    setBrowseDir(undefined);
    setListing(null);
    setError(null);
    setNewFolder(null);
  }, [visible, initialHost]);

  const browsing = browseDir !== undefined;
  const pathMode = !browsing && isPathQuery(query);
  const split = pathMode ? splitPathQuery(query.trim()) : null;
  const listDir = browsing ? (browseDir ?? undefined) : (split?.dir ?? null);

  // One in-flight guard so a slow answer for an old keystroke never overwrites the current one.
  const seq = React.useRef(0);
  React.useEffect(() => {
    if (!visible || hostId === null || listDir === null) return;
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    api.browseFolders(hostId, listDir).then(
      (res) => {
        if (mine !== seq.current) return;
        setListing(res);
        setLoading(false);
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        setListing(null);
        // In path mode a missing parent is not an error to shout about: the
        // Create row below says what will happen.
        setError(pathMode && e instanceof ApiError && e.status === 404 ? null : failure(e));
        setLoading(false);
      },
    );
  }, [visible, hostId, listDir, pathMode]);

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

  const rowStyle = ({ pressed }: { pressed: boolean }) => ({
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: space.md,
    minHeight: 56,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radii.md,
    backgroundColor: pressed ? colors.accentTint : 'transparent',
  });
  const name = { ...typography.rowTitle, color: colors.ink };
  const sub = { ...typography.meta, color: colors.ink3 };
  const action = { ...typography.rowTitle, color: colors.leaf };
  const note = { ...typography.secondary, color: colors.ink3, padding: space.lg };
  const errorText = { ...typography.secondary, color: colors.red, padding: space.lg };

  const iconButton = {
    width: 44,
    height: 44,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  };

  const header = browsing ? (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.xs,
        paddingBottom: space.sm,
        borderBottomWidth: 1,
        borderBottomColor: colors.divider,
      }}
    >
      <Pressable
        testID="folder-sheet-browse-back"
        accessibilityLabel={browsedDir ? 'Up a level' : 'Back to projects'}
        onPress={() => {
          setNewFolder(null);
          if (browsedDir) setBrowseDir(listing?.dir === browsedDir ? listing.parent : null);
          else setBrowseDir(undefined);
        }}
        style={iconButton}
      >
        <ChevronLeft size={22} color={colors.ink2} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        {browsedDir ? (
          <>
            <Text
              testID="folder-sheet-breadcrumb"
              numberOfLines={1}
              style={{ ...typography.title, color: colors.ink }}
            >
              {folderName(browsedDir)}
            </Text>
            <Text numberOfLines={1} style={sub}>
              {shortHomePath(browsedDir)}
            </Text>
          </>
        ) : (
          <Text style={{ ...typography.title, color: colors.ink }}>Browse</Text>
        )}
      </View>
      {browsedDir ? (
        <Pressable
          testID="folder-sheet-new-folder"
          accessibilityLabel="New folder"
          onPress={() => setNewFolder(newFolder === null ? '' : null)}
          style={iconButton}
        >
          <FolderPlus size={20} color={colors.ink2} />
        </Pressable>
      ) : null}
    </View>
  ) : (
    <>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: space.lg,
          paddingBottom: space.md,
        }}
      >
        <Text style={{ ...typography.title, color: colors.ink }}>Project</Text>
        {hosts.length > 1 ? (
          <Pressable
            testID="folder-sheet-host"
            accessibilityLabel="Host"
            onPress={() => setHostMenu(!hostMenu)}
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
        ) : null}
      </View>
      {hostMenu ? null : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            marginHorizontal: space.lg,
            marginBottom: space.sm,
            paddingHorizontal: space.md,
            height: 48,
            borderRadius: radii.md,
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
      )}
    </>
  );

  let body: React.ReactNode;
  if (hostMenu) {
    body = hosts.map((h) => (
      <Pressable
        key={h.hostId}
        testID={`folder-sheet-host-${h.hostId}`}
        accessibilityState={{ selected: h.hostId === hostId, disabled: !h.online }}
        onPress={() => {
          setHostId(h.hostId);
          setHostMenu(false);
          setQuery('');
        }}
        style={rowStyle}
      >
        <View style={{ flex: 1 }}>
          <Text style={name}>{h.name}</Text>
          {h.online ? null : <Text style={sub}>Offline</Text>}
        </View>
        {h.hostId === hostId ? <Check size={18} color={colors.leaf} /> : null}
      </Pressable>
    ));
  } else if (hostId === null) {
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
          <View style={{ flexDirection: 'row', gap: space.sm, padding: space.sm }}>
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
                borderRadius: radii.md,
                backgroundColor: colors.paper,
              }}
            />
            <Pressable
              testID="folder-sheet-new-folder-create"
              disabled={creating || !newFolder.trim()}
              onPress={() => void createAt(`${browsedDir.replace(/\/$/, '')}/${newFolder.trim()}`)}
              style={{
                justifyContent: 'center',
                paddingHorizontal: space.lg,
                borderRadius: radii.md,
                backgroundColor: colors.accentTint,
                opacity: creating || !newFolder.trim() ? 0.5 : 1,
              }}
            >
              <Text style={{ ...typography.label, color: colors.leaf }}>Create</Text>
            </Pressable>
          </View>
        ) : null}
        {loading ? (
          <ActivityIndicator color={colors.leaf} style={{ margin: space.lg }} />
        ) : error ? (
          <Text testID="folder-sheet-error" style={errorText}>
            {error}
          </Text>
        ) : entries.length === 0 ? (
          <Text style={note}>
            {browsedDir ? 'No subfolders here.' : 'Nothing to browse. Type a path instead.'}
          </Text>
        ) : (
          entries.map((e) => (
            <Pressable
              key={e.path}
              testID={`folder-sheet-browse-entry-${e.name}`}
              onPress={() => {
                setNewFolder(null);
                setBrowseDir(e.path);
              }}
              style={rowStyle}
            >
              <Folder size={18} color={colors.ink3} />
              <Text numberOfLines={1} style={{ ...name, flex: 1 }}>
                {e.name}
              </Text>
              <ChevronRight size={18} color={colors.inkFaint} />
            </Pressable>
          ))
        )}
      </>
    );
  } else if (pathMode) {
    body = (
      <>
        {typed ? (
          <Pressable
            testID={typedMissing ? 'folder-sheet-create' : 'folder-sheet-use-typed'}
            disabled={creating}
            onPress={() => (typedMissing ? void createAt(typed) : onPick(hostId, typed))}
            style={rowStyle}
          >
            {typedMissing ? (
              <FolderPlus size={18} color={colors.leaf} />
            ) : (
              <Check size={18} color={colors.leaf} />
            )}
            <Text numberOfLines={1} style={{ ...action, flex: 1 }}>
              {typedMissing ? 'Create' : 'Use'} {typed}
            </Text>
          </Pressable>
        ) : null}
        {loading ? (
          <ActivityIndicator color={colors.leaf} style={{ margin: space.lg }} />
        ) : error ? (
          <Text testID="folder-sheet-error" style={errorText}>
            {error}
          </Text>
        ) : (
          suggestions.map((e) => (
            <Pressable
              key={e.path}
              testID={`folder-sheet-suggestion-${e.name}`}
              onPress={() => setQuery(completePath(split?.dir ?? '/', e.name))}
              style={rowStyle}
            >
              <Folder size={18} color={colors.ink3} />
              <Text numberOfLines={1} style={{ ...name, flex: 1 }}>
                {e.name}
              </Text>
              <ChevronRight size={18} color={colors.inkFaint} />
            </Pressable>
          ))
        )}
      </>
    );
  } else {
    body = (
      <>
        {rows.length === 0 ? (
          <Text testID="folder-sheet-empty" style={note}>
            {query.trim() ? 'No matching projects' : 'No recent projects'}
          </Text>
        ) : (
          rows.map((r) => {
            const on = selected?.hostId === r.hostId && selected.folder === r.folder;
            return (
              <Pressable
                key={`${r.hostId}\u0000${r.folder}`}
                testID={`folder-sheet-row-${r.folder}`}
                accessibilityState={{ selected: on }}
                onPress={() => onPick(r.hostId, r.folder)}
                style={(st) => ({
                  ...rowStyle(st),
                  backgroundColor: on || st.pressed ? colors.accentTint : 'transparent',
                })}
              >
                <Folder size={18} color={colors.ink3} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={name}>
                    {r.name}
                  </Text>
                  <Text numberOfLines={1} style={sub}>
                    {r.shortPath}
                  </Text>
                </View>
                {on ? <Check size={18} color={colors.leaf} /> : null}
              </Pressable>
            );
          })
        )}
        <Pressable
          testID="folder-sheet-browse"
          onPress={() => setBrowseDir(null)}
          style={(s) => ({
            ...rowStyle(s),
            marginTop: space.xs,
            borderTopWidth: 1,
            borderTopColor: colors.divider,
            borderRadius: 0,
          })}
        >
          <Search size={18} color={colors.leaf} />
          <Text style={{ ...action, flex: 1 }}>Browse folders…</Text>
          <ChevronRight size={18} color={colors.inkFaint} />
        </Pressable>
      </>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onDismiss}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: fixed.backdrop }}>
        <Pressable
          style={{ flex: 1 }}
          onPress={onDismiss}
          accessibilityLabel="Dismiss folder picker"
          testID="folder-sheet-backdrop"
        />
        <View
          testID="folder-sheet"
          style={{
            height: '80%',
            backgroundColor: colors.paperRaised,
            borderTopLeftRadius: radii.lg + 4,
            borderTopRightRadius: radii.lg + 4,
            paddingBottom: insets.bottom,
          }}
        >
          <View
            style={{
              alignSelf: 'center',
              width: 36,
              height: 4,
              borderRadius: 2,
              backgroundColor: colors.divider,
              marginTop: space.sm,
              marginBottom: space.md,
            }}
          />
          <View testID={browsing ? 'folder-sheet-browser' : undefined} style={{ flex: 1 }}>
            {header}
            <ScrollView
              testID="folder-sheet-list"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingHorizontal: space.sm, paddingVertical: space.xs }}
            >
              {body}
            </ScrollView>
            {browsing && browsedDir && hostId !== null && !loading ? (
              <View
                style={{
                  paddingHorizontal: space.lg,
                  paddingTop: space.md,
                  paddingBottom: space.md,
                  borderTopWidth: 1,
                  borderTopColor: colors.divider,
                }}
              >
                <Pressable
                  testID="folder-sheet-use-folder"
                  onPress={() => onPick(hostId, browsedDir)}
                  style={({ pressed }) => ({
                    height: 50,
                    borderRadius: radii.md,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: colors.leaf,
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  <Text style={{ ...typography.label, fontSize: 16, color: colors.onAccent }}>
                    Use {folderName(browsedDir)}
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}
