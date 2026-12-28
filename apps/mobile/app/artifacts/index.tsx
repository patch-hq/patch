// Artifacts (spec/14 § Artifacts — The library): every chat's artifacts, newest first, and the
// templates kept from them.

import React from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Archive, ArrowLeft, Copy, MessageSquare, Trash2 } from 'lucide-react-native';
import {
  api,
  saveAsTemplate,
  useArtifactList,
  useTemplates,
  type LoadView,
  type ArtifactTemplate,
  type LibraryArtifact,
} from '@patch/client';
import { count } from '@patch/wire';
import { ArtifactRow } from '../../src/components/ArtifactRow';
import { ArtifactViewerHost, openArtifactViewer } from '../../src/components/ArtifactViewer';
import { NotLoaded } from '../../src/components/NotLoaded';
import { SearchField } from '../../src/components/ui/SearchField';
import { Seg } from '../../src/components/webhooks/Seg';
import { agoLabel } from '../../src/lib/agoLabel';
import { reportFailure } from '../../src/lib/dialogs';
import { useGoBack } from '../../src/lib/goBack';
import { deriveChatTitle } from '../../src/lib/labels';
import { chatAboutTemplate, confirmDeleteTemplate } from '../../src/lib/templates';
import { space, typography, useTheme } from '../../src/lib/theme';

const TABS = [
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'templates', label: 'Templates' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const ARTIFACT_MENU = [
  { id: 'chat', label: 'Open chat', icon: MessageSquare, testID: 'artifact-open-chat' },
  { id: 'template', label: 'Save as template', icon: Copy, testID: 'artifact-save-template' },
  { id: 'archive', label: 'Archive', icon: Archive, testID: 'artifact-archive' },
];
const TEMPLATE_MENU = [
  { id: 'chat', label: 'Open in chat', icon: MessageSquare, testID: 'template-open-chat' },
  { id: 'delete', label: 'Delete', icon: Trash2, destructive: true, testID: 'template-delete' },
];

function List<T>({
  rows,
  load,
  empty,
  keyOf,
  row,
  onEnd,
}: {
  rows: T[] | undefined;
  load: { view: LoadView; error: string | null; retry(): void };
  empty: string;
  keyOf(item: T): string;
  row(item: T): React.ReactElement;
  onEnd?: () => void;
}): React.ReactElement {
  const colors = useTheme();
  if (rows === undefined) {
    return (
      <View style={{ padding: space.md }}>
        <NotLoaded
          view={load.view}
          error={load.view === 'failed' ? load.error : null}
          onRetry={load.retry}
        />
      </View>
    );
  }
  if (rows.length === 0) {
    return (
      <Text testID="artifacts-empty" style={{ padding: space.md, color: colors.ink3 }}>
        {empty}
      </Text>
    );
  }
  return (
    <FlatList
      data={rows}
      keyExtractor={keyOf}
      renderItem={({ item }) => row(item)}
      onEndReached={onEnd}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: space.md, paddingTop: space.xs }}
    />
  );
}

function Artifacts({ query, onSaved }: { query: string; onSaved(): void }): React.ReactElement {
  const router = useRouter();
  const { artifacts, view, error, more, refresh } = useArtifactList({ q: query });
  const act = (a: LibraryArtifact, id: string): void => {
    if (id === 'chat') router.push(`/chats/${a.chatId}`);
    else if (id === 'template')
      void saveAsTemplate(a).then(onSaved, (e: unknown) => reportFailure('save', e));
    else
      void api
        .archiveChatArtifacts(a.chatId, [a.artifactId])
        .then(refresh, (e: unknown) => reportFailure('archive', e));
  };
  return (
    <List
      rows={artifacts}
      load={{ view, error, retry: () => void refresh() }}
      empty={query.trim() ? 'No artifacts match.' : 'No artifacts yet'}
      keyOf={(a) => `${a.chatId}/${a.artifactId}`}
      onEnd={more}
      row={(a) => (
        <ArtifactRow
          testID={`artifact-row-${a.artifactId}`}
          name={a.title}
          thumbUrl={a.thumbUrl}
          about={`${deriveChatTitle({ name: a.chatName, chatId: a.chatId, folder: '' })} · ${agoLabel(a.updatedAt)}`}
          menu={ARTIFACT_MENU}
          onOpen={() =>
            openArtifactViewer(a.url, a.title, {
              kind: 'artifact',
              chatId: a.chatId,
              artifactId: a.artifactId,
            })
          }
          onSelect={(id) => act(a, id)}
        />
      )}
    />
  );
}

function Templates({ query }: { query: string }): React.ReactElement {
  const router = useRouter();
  const { templates, view, error, retry } = useTemplates();
  const needle = query.trim().toLowerCase();
  const act = (t: ArtifactTemplate, id: string): void => {
    if (id === 'chat') void chatAboutTemplate(t, router);
    else confirmDeleteTemplate(t);
  };
  return (
    <List
      rows={templates?.filter((t) => t.name.toLowerCase().includes(needle))}
      load={{ view, error, retry: () => void retry() }}
      empty={needle ? 'No templates match.' : 'No templates yet'}
      keyOf={(t) => t.templateId}
      row={(t) => (
        <ArtifactRow
          testID={`template-row-${t.templateId}`}
          name={t.name}
          thumbUrl={t.thumbUrl}
          about={t.used === 0 ? 'Not used yet' : count(t.used, 'artifact')}
          menu={TEMPLATE_MENU}
          onOpen={() => router.push(`/artifacts/${t.templateId}` as Href)}
          onSelect={(id) => act(t, id)}
        />
      )}
    />
  );
}

export default function ArtifactsScreen(): React.ReactElement {
  const colors = useTheme();
  const goBack = useGoBack('/(tabs)/jobs');
  const [tab, setTab] = React.useState<Tab>('artifacts');
  const [query, setQuery] = React.useState('');
  const show = (next: Tab): void => {
    setQuery('');
    setTab(next);
  };
  return (
    <View testID="artifacts-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          padding: space.md,
          paddingBottom: space.sm,
        }}
      >
        <Pressable
          testID="artifacts-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={space.sm}
        >
          <ArrowLeft size={22} color={colors.ink2} />
        </Pressable>
        <Text accessibilityRole="header" style={{ ...typography.title, color: colors.ink }}>
          Artifacts
        </Text>
      </View>
      <View style={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>
        <Seg testID="artifacts-tab" options={TABS} value={tab} onChange={show} />
      </View>
      <SearchField
        testID="artifacts-search"
        placeholder={`Search ${tab}`}
        value={query}
        onChangeText={setQuery}
      />
      {tab === 'artifacts' ? (
        <Artifacts query={query} onSaved={() => show('templates')} />
      ) : (
        <Templates query={query} />
      )}
      <ArtifactViewerHost />
    </View>
  );
}
