// Open a file (spec/15 § Files): one screen for every subject. Before anything is typed it lists what agents
// edited in this chat, recent files and where to browse; typing shows folders, files and lines. A choice
// opens as a tab of the workspace the screen was opened from.

import {
  absolutePath,
  fileKey,
  newFilePlace,
  useChangesStore,
  useChatStore,
  useNewChatDraftStore,
  usePlacesStore,
  useTabsStore,
  type Subject,
} from '@patch/client';
import { useFocusEffect } from 'expo-router';
import React from 'react';
import { BackHandler, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { FilePlus, Folder, Search, X } from 'lucide-react-native';
import { FileRow } from './FileRow';
import { FileSearchResults } from './FileSearchResults';
import { FolderView } from './FolderView';
import { NewFileDialog } from './NewFileDialog';
import { RecentFiles } from './RecentFiles';
import { Section } from './Section';
import { Group } from '../ui/Group';
import { FIND_PLACEHOLDER, HostAway, useFilesHost } from './FilesOverview';
import { BackButton, ScreenHeader } from '../ScreenHeader';
import { baseName, folderOf, tilde } from '../../lib/filePaths';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { kindOf } from '../../lib/typedPath';
import { useFileSearch } from '../../lib/useFileSearch';

/** The host and project the subject is about; the Files tab has no project. */
function useSubjectFacts(subject: Subject): { hostId: string | null; project: string | null } {
  const chat = useChatStore((s) => (subject.kind === 'chat' ? s.chats[subject.chatId] : undefined));
  const draft = useNewChatDraftStore((s) =>
    subject.kind === 'newChat' ? s.drafts[subject.draft] : undefined,
  );
  const filesHost = useFilesHost();
  const held = chat ?? draft;
  return subject.kind === 'files'
    ? { hostId: filesHost, project: null }
    : { hostId: held?.hostId ?? null, project: held?.folder || null };
}

export function OpenFile({
  subject,
  hostId: asked,
  browse,
  typing,
  onClose,
}: {
  subject: Subject;
  /** A host the screen was opened for, instead of the subject's. */
  hostId: string | undefined;
  /** A folder to start in. */
  browse: string | undefined;
  /** Opened from a search box or a magnifier: ready to type. */
  typing: boolean;
  onClose(): void;
}): React.ReactElement {
  const colors = useTheme();
  const facts = useSubjectFacts(subject);
  const hostId = asked ?? facts.hostId;
  const [query, setQuery] = React.useState('');
  const [folders, setFolders] = React.useState<string[]>(browse ? [browse] : []);
  const places = usePlacesStore((s) => (hostId ? s.byHost[hostId] : undefined));
  const home = places?.home ?? null;
  const changes = useChangesStore((s) => (hostId ? s.byHost[hostId] : undefined));
  React.useEffect(() => {
    if (hostId) {
      void usePlacesStore.getState().load(hostId);
      void useChangesStore.getState().load(hostId);
    }
  }, [hostId]);

  const text = query.trim();
  const search = useFileSearch(
    hostId ?? '',
    hostId ? home : null,
    facts.project ?? undefined,
    query,
  );
  const typed = hostId && text !== '' ? absolutePath(text, home) : null;
  const openOn = (host: string, path: string, line?: number): void => {
    useTabsStore
      .getState()
      .open(subject, { kind: 'file', hostId: host, path, ...(line !== undefined && { line }) });
    onClose();
  };
  const open = (path: string, line?: number): void => {
    if (hostId) openOn(hostId, path, line);
  };
  const [naming, setNaming] = React.useState(false);
  const root = facts.project ?? home;
  const place = root === null ? null : newFilePlace(text, root, home);
  // A folder already beneath is returned to, not stacked again.
  const browseTo = (path: string): void =>
    setFolders((f) => (f.includes(path) ? f.slice(0, f.indexOf(path) + 1) : [...f, path]));
  const tops = React.useRef<Record<string, number>>({});
  // One folder up; the folder the screen was opened on has the caller's screen above it.
  const below = folders.length > (browse ? 1 : 0);
  const up = React.useCallback(() => setFolders((f) => f.slice(0, -1)), []);
  useFocusEffect(
    React.useCallback(() => {
      if (!below) return;
      const press = BackHandler.addEventListener('hardwareBackPress', () => {
        up();
        return true;
      });
      return () => press.remove();
    }, [below, up]),
  );
  const [refused, setRefused] = React.useState<string | null>(null);
  React.useEffect(() => setRefused(null), [text]);
  const goTyped = async (): Promise<void> => {
    if (!hostId || !typed) return;
    setRefused(null);
    try {
      if ((await kindOf(hostId, typed)) === 'dir') browseTo(typed);
      else open(typed);
    } catch (err) {
      setRefused(err instanceof Error ? err.message : String(err));
    }
  };
  const folder = folders.at(-1);
  const edited = (changes ?? []).filter(
    (c) => subject.kind === 'chat' && c.chatId === subject.chatId,
  );
  const browseFrom = [
    ...(facts.project ? [{ label: baseName(facts.project), path: facts.project }] : []),
    ...(places?.places ?? []).filter((p) => p.kind === 'skills' || p.kind === 'root'),
  ];

  if (hostId && folder) {
    return (
      <View testID="open-file" style={{ flex: 1, backgroundColor: colors.paper }}>
        <ScreenHeader title={baseName(folder)} onBack={below ? up : onClose} />
        <FolderView
          key={folder}
          hostId={hostId}
          path={folder}
          top={tops.current[folder] ?? 0}
          onTop={(top) => (tops.current[folder] = top)}
          onFolder={browseTo}
          onFile={(to) => open(to)}
        />
      </View>
    );
  }
  const newFile = place ? (
    <View style={{ marginTop: space.lg }}>
      <Group>
        <FileRow
          testID="open-file-new"
          name={`New file ${place.name}`.trim()}
          icon={FilePlus}
          {...(text !== '' && { detail: tilde(place.folder, home), stacked: true })}
          onPress={() => setNaming(true)}
        />
      </Group>
    </View>
  ) : null;
  return (
    <View testID="open-file" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingTop: space.sm,
          paddingLeft: space.xs,
          paddingRight: space.md,
        }}
      >
        <BackButton onPress={onClose} />
        <View
          style={{
            flex: 1,
            height: 48,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingLeft: space.md,
            borderRadius: radii.lg,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Search size={18} color={colors.ink3} />
          <TextInput
            testID="open-file-search"
            autoFocus={typing}
            value={query}
            onChangeText={setQuery}
            placeholder={FIND_PLACEHOLDER}
            placeholderTextColor={colors.inkFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ ...typography.body, flex: 1, height: 48, color: colors.ink }}
          />
          {query === '' ? null : (
            <Pressable
              testID="open-file-clear"
              accessibilityRole="button"
              accessibilityLabel="Clear"
              onPress={() => setQuery('')}
              style={{ width: 44, height: 48, alignItems: 'center', justifyContent: 'center' }}
            >
              <X size={18} color={colors.ink3} />
            </Pressable>
          )}
        </View>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: space.xl }}
      >
        {hostId ? <HostAway hostId={hostId} /> : null}
        {!hostId ? (
          <Text style={{ ...typography.body, color: colors.ink3, padding: space.lg }}>
            No host online
          </Text>
        ) : text === '' ? (
          <>
            {newFile}
            {edited.length > 0 ? (
              <Section title="Edited in this chat">
                {edited.map((c) => (
                  <FileRow
                    key={c.path}
                    testID={`changed-${fileKey(hostId, c.path)}`}
                    name={baseName(c.path)}
                    detail={folderOf(c.path, home)}
                    stacked
                    live={c.state === 'editing'}
                    onPress={() => open(c.path)}
                  />
                ))}
              </Section>
            ) : null}
            <RecentFiles hostId={hostId} home={home} onOpen={(path) => open(path)} />
            <Section title="Browse">
              {browseFrom.map((p) => (
                <FileRow
                  key={p.path}
                  name={p.label}
                  kind="dir"
                  detail={tilde(p.path, home)}
                  stacked
                  chevron
                  onPress={() => browseTo(p.path)}
                />
              ))}
            </Section>
          </>
        ) : typed ? (
          <>
            <Section title="Go to">
              <FileRow
                testID="go-typed"
                name={typed}
                icon={Folder}
                chevron
                onPress={() => void goTyped()}
              />
            </Section>
            {refused ? (
              <Text
                testID="go-typed-error"
                style={{ ...typography.body, color: colors.red, padding: space.lg }}
              >
                {refused}
              </Text>
            ) : null}
            {newFile}
          </>
        ) : (
          <FileSearchResults
            search={search}
            query={text}
            root={home ?? '/'}
            home={home}
            project={facts.project}
            onOpen={open}
            onFolder={browseTo}
          >
            {newFile}
          </FileSearchResults>
        )}
      </ScrollView>
      {naming && hostId && place ? (
        <NewFileDialog
          hostId={hostId}
          folder={place.folder}
          name={place.name}
          onClose={() => setNaming(false)}
          onCreated={openOn}
        />
      ) : null}
    </View>
  );
}
