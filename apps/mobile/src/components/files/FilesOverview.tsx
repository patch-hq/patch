// The Files tab's top level (spec/15 § Files): the host chip, the search box (which opens Open a file), then
// favourites, recent files, the host's projects, what agents edited and the other places to start from.

import {
  fileKey,
  hostNameOf,
  useChangesStore,
  useChatStore,
  useFavourites,
  useHostAway,
  useNavStore,
  usePlacesStore,
  usePresenceStore,
} from '@patch/client';
import type { HostFilePlace } from '@patch/wire';
import React from 'react';
import { ChevronDown, Plus, Search, Server } from 'lucide-react-native';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { FileRow } from './FileRow';
import { HostSheet } from './HostSheet';
import { NewFileDialog } from './NewFileDialog';
import { RecentFiles } from './RecentFiles';
import { Section } from './Section';
import { HeaderButton } from '../ScreenHeader';
import { agoLabel } from '../../lib/agoLabel';
import { baseName, folderOf, tilde } from '../../lib/filePaths';
import { deriveChatTitle } from '../../lib/labels';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { useOpenFile, useOpenFileScreen } from '../../lib/workspace';

export const FIND_PLACEHOLDER = 'Find a file, a line or a path';

/** The host the tab shows: the one chosen, else the first online. */
export function useFilesHost(): string | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const chosen = useNavStore((s) => s.host);
  return chosen && hosts[chosen]
    ? chosen
    : (Object.values(hosts).find((h) => h.online)?.hostId ?? null);
}

export function FilesOverview({ hostId }: { hostId: string | null }): React.ReactElement {
  const colors = useTheme();
  const hosts = usePresenceStore((s) => s.hosts);
  const openFileScreen = useOpenFileScreen();
  const openFile = useOpenFile();
  const [naming, setNaming] = React.useState(false);
  const [sheet, setSheet] = React.useState(false);
  const places = usePlacesStore((s) => (hostId ? s.byHost[hostId] : undefined));
  React.useEffect(() => {
    if (hostId) {
      void usePlacesStore.getState().load(hostId);
      void useChangesStore.getState().load(hostId);
    }
  }, [hostId]);
  return (
    <View testID="files-tab" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={{ paddingHorizontal: space.md, paddingTop: space.lg }}>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
        >
          <Pressable
            testID="files-host"
            onPress={() => setSheet(true)}
            accessibilityRole="button"
            accessibilityLabel="Host"
            style={{
              flexShrink: 1,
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
          {hostId ? (
            <HeaderButton
              testID="files-new"
              label="New file"
              icon={<Plus size={22} color={colors.ink} />}
              onPress={() => setNaming(true)}
            />
          ) : null}
        </View>
        <Pressable
          testID="files-search"
          onPress={() => openFileScreen({ typing: true, ...(hostId && { hostId }) })}
          accessibilityRole="search"
          accessibilityLabel={FIND_PLACEHOLDER}
          style={{
            marginTop: space.sm,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            padding: space.md,
            borderRadius: radii.lg,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Search size={18} color={colors.ink3} />
          <Text style={{ ...typography.body, color: colors.inkFaint }}>{FIND_PLACEHOLDER}</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: space.xl }}>
        {hostId ? (
          <>
            <HostAway hostId={hostId} />
            <Overview hostId={hostId} home={places?.home ?? null} />
          </>
        ) : (
          <Text style={{ ...typography.body, color: colors.ink3, padding: space.lg }}>
            No host online
          </Text>
        )}
      </ScrollView>
      {naming && hostId ? (
        <NewFileDialog
          hostId={hostId}
          folder={places?.home ?? ''}
          onClose={() => setNaming(false)}
          onCreated={openFile}
        />
      ) : null}
      {sheet && hostId ? (
        <HostSheet
          hostId={hostId}
          onClose={() => setSheet(false)}
          onHost={(id) => {
            useNavStore.getState().setHost(id);
            setSheet(false);
          }}
        />
      ) : null}
    </View>
  );
}

/** Why nothing here loads, when it is the host that is away. */
export function HostAway({ hostId }: { hostId: string }): React.ReactElement | null {
  const colors = useTheme();
  const away = useHostAway(hostId);
  return away ? (
    <Text
      testID="files-host-away"
      style={{ ...typography.body, color: colors.ink3, padding: space.lg }}
    >
      {away}
    </Text>
  ) : null;
}

function Overview({ hostId, home }: { hostId: string; home: string | null }): React.ReactElement {
  const openFile = useOpenFile();
  const changes = useChangesStore((s) => s.byHost[hostId]);
  const places = usePlacesStore((s) => s.byHost[hostId]?.places);
  const projects = (places ?? []).filter((p) => p.kind === 'project');
  const other = (places ?? []).filter((p) => p.kind !== 'project');
  const folders = useFavourites(hostId, 'dir');
  const files = useFavourites(hostId, 'file');
  const editsOpen = useNavStore((s) => s.recentEditsOpen);
  const openFolder = (path: string): void => useNavStore.getState().trailPush(hostId, path);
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
              stacked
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
              stacked
              onPress={() => openFile(hostId, path)}
            />
          ))}
        </Section>
      ) : null}
      <RecentFiles hostId={hostId} home={home} onOpen={(path) => openFile(hostId, path)} />
      {projects.length > 0 ? (
        <PlaceSection title="Projects" places={projects} home={home} onOpen={openFolder} />
      ) : null}
      {changes && changes.length > 0 ? (
        <Section
          title="Recently edited by agents"
          open={editsOpen}
          onToggle={() => useNavStore.getState().setRecentEditsOpen(!editsOpen)}
          testID="recent-edits"
        >
          {changes.map((c) => (
            <ChangedRow
              key={c.path}
              hostId={hostId}
              change={c}
              onPress={() => openFile(hostId, c.path)}
            />
          ))}
        </Section>
      ) : null}
      {other.length > 0 ? (
        <PlaceSection title="Other places" places={other} home={home} onOpen={openFolder} />
      ) : null}
    </>
  );
}

function PlaceSection({
  title,
  places,
  home,
  onOpen,
}: {
  title: string;
  places: readonly HostFilePlace[];
  home: string | null;
  onOpen(path: string): void;
}): React.ReactElement {
  return (
    <Section title={title}>
      {places.map((p) => (
        <FileRow
          key={p.path}
          name={p.label}
          kind="dir"
          detail={tilde(p.path, home)}
          stacked
          chevron
          onPress={() => onOpen(p.path)}
        />
      ))}
    </Section>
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
