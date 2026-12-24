// Files tab, top level (spec/15 § Files): the host, a search box, favourites, what agents edited, recent files
// and places. It reopens where the user left it (`useReopenLast`). The tab bar below already clears the system
// navigation bar, so the list pads only its own spacing — the inset is counted once.

import {
  fileKey,
  hostNameOf,
  useChangesStore,
  useChatStore,
  useNavStore,
  useFavourites,
  useHostAway,
  usePlacesStore,
  usePresenceStore,
} from '@patch/client';
import React from 'react';
import { ScrollView, Text, TextInput, View, Pressable } from 'react-native';
import { ChevronDown, Folder, Search, Server } from 'lucide-react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { FileRow } from '../../src/components/files/FileRow';
import { FileSearchResults } from '../../src/components/files/FileSearchResults';
import { HostSheet } from '../../src/components/files/HostSheet';
import { Section } from '../../src/components/files/Section';
import { agoLabel } from '../../src/lib/agoLabel';
import { baseName, folderOf, tilde } from '../../src/lib/filePaths';
import { fileRoute, folderRoute } from '../../src/lib/filesRoutes';
import { deriveChatTitle } from '../../src/lib/labels';
import { fonts, radii, space, typography, useTheme } from '../../src/lib/theme';
import { absoluteFrom, kindOf } from '../../src/lib/typedPath';
import { useFileSearch } from '../../src/lib/useFileSearch';
import { useReopenLast } from '../../src/lib/useReopenLast';

export default function FilesTab(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  useReopenLast();
  const hosts = usePresenceStore((s) => s.hosts);
  const chosen = useNavStore((s) => s.host);
  const hostId =
    chosen && hosts[chosen] ? chosen : (Object.values(hosts).find((h) => h.online)?.hostId ?? null);
  const [sheet, setSheet] = React.useState(false);
  const [query, setQuery] = React.useState('');
  useFocusEffect(React.useCallback(() => () => setQuery(''), []));

  React.useEffect(() => {
    if (hostId) {
      void usePlacesStore.getState().load(hostId);
      void useChangesStore.getState().load(hostId);
    }
  }, [hostId]);

  const away = useHostAway(hostId ?? '');
  const places = usePlacesStore((s) => (hostId ? s.byHost[hostId] : undefined));
  const home = places?.home ?? null;
  const search = useFileSearch(hostId ?? '', hostId ? home : null, query);
  const typed = hostId ? absoluteFrom(query, home) : null;

  const open = (path: string, line?: number): void => {
    if (hostId) router.push(fileRoute(hostId, path, line === undefined ? {} : { line }));
  };
  const openTyped = async (): Promise<void> => {
    if (!hostId || !typed) return;
    router.push(
      (await kindOf(hostId, typed)) === 'dir'
        ? folderRoute(hostId, typed)
        : fileRoute(hostId, typed),
    );
  };

  return (
    <View testID="files-tab" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={{ paddingHorizontal: space.md, paddingTop: space.lg }}>
        <Pressable
          testID="files-host"
          onPress={() => setSheet(true)}
          accessibilityRole="button"
          accessibilityLabel="Host"
          style={{
            alignSelf: 'flex-start',
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingVertical: space.xs + 2,
            paddingHorizontal: space.md,
            borderRadius: radii.pill,
            borderWidth: 1,
            borderColor: colors.divider,
          }}
        >
          <Server size={15} color={colors.ink2} />
          <Text style={{ ...typography.label, color: colors.ink }}>
            {hostId ? hostNameOf(hosts[hostId]) : 'No host'}
          </Text>
          <ChevronDown size={14} color={colors.ink3} />
        </Pressable>
        <View
          style={{
            marginTop: space.sm,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingHorizontal: space.md,
            borderRadius: radii.lg,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Search size={18} color={colors.ink3} />
          <TextInput
            testID="files-search"
            value={query}
            onChangeText={setQuery}
            placeholder="Find a file or a line"
            placeholderTextColor={colors.inkFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ ...typography.body, flex: 1, color: colors.ink, paddingVertical: space.md }}
          />
        </View>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: space.xl }}
      >
        {away ? (
          <Text
            testID="files-host-away"
            style={{ fontFamily: fonts.body, color: colors.ink3, padding: space.lg }}
          >
            {away}
          </Text>
        ) : null}
        {!hostId ? (
          <Text style={{ fontFamily: fonts.body, color: colors.ink3, padding: space.lg }}>
            No host online
          </Text>
        ) : query.trim() === '' ? (
          <Overview hostId={hostId} home={home} />
        ) : typed ? (
          <Section title="Go to">
            <FileRow
              testID="go-typed"
              name={typed}
              icon={Folder}
              chevron
              onPress={() => void openTyped()}
            />
          </Section>
        ) : (
          <FileSearchResults search={search} root={home ?? '/'} onOpen={open} />
        )}
      </ScrollView>
      {sheet && hostId ? (
        <HostSheet
          hostId={hostId}
          onClose={() => setSheet(false)}
          onHost={(id) => {
            useNavStore.getState().setHost(id);
            setSheet(false);
          }}
          onFolder={async (path) => {
            if ((await kindOf(hostId, path)) !== 'dir') throw new Error(`${path} is not a folder`);
            setSheet(false);
            router.push(folderRoute(hostId, path));
          }}
        />
      ) : null}
    </View>
  );
}

function Overview({ hostId, home }: { hostId: string; home: string | null }): React.ReactElement {
  const router = useRouter();
  const changes = useChangesStore((s) => s.byHost[hostId]);
  const recents = useNavStore((s) => s.recents[hostId]);
  const places = usePlacesStore((s) => s.byHost[hostId]?.places);
  const folders = useFavourites(hostId, 'dir');
  const files = useFavourites(hostId, 'file');
  const editsOpen = useNavStore((s) => s.recentEditsOpen);
  const openFile = (path: string): void => router.push(fileRoute(hostId, path));
  const openFolder = (path: string): void => router.push(folderRoute(hostId, path));
  return (
    <>
      {folders.length + files.length > 0 ? (
        <Section title="Favourites">
          {folders.map((path) => (
            <FileRow
              key={`dir:${path}`}
              testID={`favourite-${path}`}
              name={baseName(path)}
              kind="dir"
              detail={folderOf(path, home)}
              chevron
              onPress={() => openFolder(path)}
            />
          ))}
          {files.map((path) => (
            <FileRow
              key={`file:${path}`}
              testID={`favourite-${path}`}
              name={baseName(path)}
              detail={folderOf(path, home)}
              onPress={() => openFile(path)}
            />
          ))}
        </Section>
      ) : null}
      {changes && changes.length > 0 ? (
        <Section
          title="Recently edited by agents"
          open={editsOpen}
          onToggle={() => useNavStore.getState().setRecentEditsOpen(!editsOpen)}
          testID="recent-edits"
        >
          {changes.map((c) => (
            <ChangedRow key={c.path} hostId={hostId} change={c} onPress={() => openFile(c.path)} />
          ))}
        </Section>
      ) : null}
      {recents && recents.length > 0 ? (
        <Section title="Recent">
          {recents.map((path) => (
            <FileRow
              key={path}
              name={baseName(path)}
              detail={folderOf(path, home)}
              onPress={() => openFile(path)}
            />
          ))}
        </Section>
      ) : null}
      <Section title="Places">
        {(places ?? []).map((p) => (
          <FileRow
            key={p.path}
            name={p.label}
            kind="dir"
            detail={tilde(p.path, home)}
            chevron
            onPress={() => openFolder(p.path)}
          />
        ))}
      </Section>
    </>
  );
}

function ChangedRow({
  hostId,
  change,
  onPress,
}: {
  hostId: string;
  change: { path: string; chatId: string; state: 'editing' | 'done'; at: number };
  onPress(): void;
}): React.ReactElement {
  const chat = useChatStore((s) => s.chats[change.chatId]);
  const who = chat ? deriveChatTitle(chat) : 'An agent';
  const live = change.state === 'editing';
  return (
    <FileRow
      testID={`changed-${fileKey(hostId, change.path)}`}
      name={baseName(change.path)}
      detail={`${who} · ${live ? 'editing now' : agoLabel(change.at)}`}
      stacked
      live={live}
      onPress={onPress}
    />
  );
}
