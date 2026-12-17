// Chats tab — a slim header, the view row, then one flat list: Manager, Drafts,
// Pinned, a card per project, Recent projects. Hidden, Archived, Snoozed, Deleted and
// Automations are screens of their own, reached from the header's ⋯ menu. Search asks the
// server (spec/03 § Chat search) once the query is long enough to send; a shorter one
// filters the loaded rows locally. Mirrors the web sidebar's shape (spec/15 ##
// Chats tab); the layout itself is lib/chatList.ts.

import React from 'react';
import { FlatList, View } from 'react-native';
import { CHAT_SEARCH_DEFAULT_EXCLUDE, type ChatSearchFilter } from '@patch/wire';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { AppUpdateBanner } from '../../src/components/AppUpdateBanner';
import { BatchView } from '../../src/components/BatchView';
import { ListEntryView } from '../../src/components/chats/ListEntryView';
import { ChatsHeader } from '../../src/components/chats/ChatsHeader';
import { useHasDrafts } from '../../src/components/chats/DraftsSection';
import { LifecycleMenu } from '../../src/components/chats/LifecycleMenu';
import { SearchResults } from '../../src/components/chats/SearchResults';
import { setDragEnabled, useTaskDragLayer } from '../../src/components/chats/TaskDrag';
import { useTasksGrouping } from '../../src/components/chats/TaskEntries';
import { NeedsUpdateBanner } from '../../src/components/NeedsUpdateBanner';
import { OfflineBanner } from '../../src/components/OfflineBanner';
import { SidebarViewRow, useEffectiveGrouping } from '../../src/components/ViewRow';
import { useHeldAttention } from '../../src/lib/attentionHold';
import { buildList, entryKey, type Grouping, type ListEntry } from '../../src/lib/chatList';
import { searchableQuery } from '../../src/lib/chatSearch';
import { applySidebarView } from '../../src/lib/sidebarView';
import { listBottomInset, useTheme } from '../../src/lib/theme';
import { useBatchStore, useBatchView } from '../../src/stores/batchStore';
import { useChatStore } from '../../src/stores/chatStore';
import { useHostNames } from '../../src/stores/presenceStore';
import { useRosterVersion } from '../../src/stores/rosterIndex';
import { useExperimental } from '../../src/stores/settingsStore';
import { useUiStore } from '../../src/stores/uiStore';

export default function ChatsScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // The status-bar ready chip opens `patch://chats?view=unread` (spec/15 § Ready
  // chip): land on the Unread view, then drop the param so it is not re-applied.
  const { view: linkedView } = useLocalSearchParams<{ view?: string }>();
  React.useEffect(() => {
    if (linkedView !== 'unread') return;
    const ui = useUiStore.getState();
    applySidebarView('unread', {
      setBatchMode: (on) => useBatchStore.getState().setMode(on ? 'batch' : 'regular'),
      setAttentionOnly: ui.setAttentionOnly,
      setStateFilter: ui.setStateFilter,
    });
    router.setParams({ view: undefined });
  }, [linkedView, router]);

  // `searching` is whether the header shows the field. A query long enough to send
  // swaps the list for the server's results; a shorter one keeps the instant local
  // filter over the list rather than doing nothing while the user is mid-word.
  const [searching, setSearching] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [exclude, setExclude] = React.useState<readonly ChatSearchFilter[]>(
    CHAT_SEARCH_DEFAULT_EXCLUDE,
  );
  const toggleGroup = React.useCallback(
    (g: ChatSearchFilter) =>
      setExclude((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g])),
    [],
  );
  const [menuOpen, setMenuOpen] = React.useState(false);
  const serverQuery = searching ? searchableQuery(query) : null;

  // Batch mode (spec/15 § Batch view) swaps the whole column for BatchView, which
  // owns its own scroll region.
  const managerOn = useExperimental('experimentalManager');
  const { running: batchRunning, shown: batchMode } = useBatchView();

  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const stateFilter = useUiStore((s) => s.stateFilter);
  const sidebarGrouping = useEffectiveGrouping();
  const hostNames = useHostNames();
  const tasks = useTasksGrouping(sidebarGrouping === 'tasks');
  const unread = useHeldAttention(attentionOnly);
  // Dragging reorders the whole list, so it is off while a search or filter narrows it.
  const dragLayer = useTaskDragLayer<ListEntry>();
  setDragEnabled(
    tasks.input !== null && query.trim() === '' && unread === null && stateFilter === 'all',
  );
  const hasDrafts = useHasDrafts();

  const grouping = React.useMemo<Grouping>(
    () =>
      tasks.input === null
        ? { by: sidebarGrouping === 'status' ? 'status' : 'project' }
        : { by: 'tasks', input: tasks.input },
    [sidebarGrouping, tasks.input],
  );
  // The list is rebuilt when a chat changes section or order. What a state filter, the
  // Unread view or status grouping read (badge, attention) is followed only while one is on.
  const structure = useRosterVersion();
  const status = useRosterVersion(
    'status',
    attentionOnly || stateFilter !== 'all' || sidebarGrouping === 'status',
  );
  const entries = React.useMemo(
    () =>
      buildList({
        rows: useChatStore.getState().chats,
        query,
        unread,
        stateFilter,
        grouping,
        manager: managerOn,
        drafts: hasDrafts,
        hostNames,
      }),
    // `structure` stands for the roster: it moves when a chat changes section,
    // order or title, not on every streamed token.
    [structure, status, query, unread, stateFilter, grouping, managerOn, hasDrafts, hostNames],
  );

  const closeSearch = React.useCallback((): void => {
    setQuery('');
    setExclude(CHAT_SEARCH_DEFAULT_EXCLUDE);
    setSearching(false);
  }, []);

  // Pressing the Chats tab while on it returns to the plain list: search and the ⋯ menu close.
  const navigation = useNavigation();
  React.useEffect(
    () =>
      navigation.addListener('tabPress' as never, () => {
        if (!navigation.isFocused()) return;
        closeSearch();
        setMenuOpen(false);
      }),
    [navigation, closeSearch],
  );
  const renderItem = React.useCallback(
    ({ item }: { item: ListEntry }) => <ListEntryView entry={item} renderTask={tasks.render} />,
    [tasks.render],
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <ChatsHeader
        searching={searching}
        query={query}
        onQuery={setQuery}
        onOpenSearch={() => setSearching(true)}
        onCloseSearch={closeSearch}
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen((open) => !open)}
      />
      {batchRunning || serverQuery !== null ? null : <SidebarViewRow />}
      <OfflineBanner />
      <AppUpdateBanner />
      <NeedsUpdateBanner />
      {batchMode ? (
        <BatchView />
      ) : serverQuery !== null ? (
        <SearchResults query={serverQuery} exclude={exclude} onToggle={toggleGroup} />
      ) : (
        dragLayer.wrap(
          <FlatList
            data={entries}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={listBottomInset}
            keyExtractor={entryKey}
            renderItem={renderItem}
            {...dragLayer.listProps}
          />,
        )
      )}
      {menuOpen ? <LifecycleMenu onClose={() => setMenuOpen(false)} /> : null}
    </View>
  );
}
