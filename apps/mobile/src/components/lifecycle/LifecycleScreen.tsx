// A cold-storage screen of the Chats tab (spec/15 ## Lifecycle screens): Hidden,
// Archived, Snoozed or Deleted, all one screen over a chat query.
// What it filters, sorts and does in bulk is the wire's `SECTION_VIEWS[kind]`;
// the rows are the server's answer, paged as the list is scrolled, never the
// chat store's.
import React from 'react';
import { BackHandler, FlatList, Pressable, Text, View } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import {
  SECTION_VIEWS,
  sortOfView,
  viewQuery,
  type BulkAction,
  type ChatQuery,
  type ViewKind,
} from '@patch/wire';
import {
  NO_SELECTION,
  isSelected,
  selectAll,
  selectedCount,
  targetOf,
  toggle,
  useRetryView,
  withHeadings,
  type QueryItem,
  type Selection,
} from '@patch/client';
import type { CardPos } from '../../lib/chatList';
import { NotLoaded } from '../NotLoaded';
import { bulkChats } from '../../lib/bulkChats';
import { EMPTY_STATES } from '../../lib/emptyStates';
import { useGoBack } from '../../lib/goBack';
import { LIFECYCLE_SCREENS } from '../../lib/lifecycleScreens';
import { compactTime } from '../../lib/compactTime';
import { space, typography, useTheme } from '../../lib/theme';
import { useChatQuery } from '../../lib/useChatQuery';
import { ChatRowItem } from '../ChatRow';
import { EmptyState } from '../EmptyState';
import { ProjectHeader } from '../chats/ProjectCard';
import { FilterSheet } from './FilterSheet';
import { LifecycleToolbar } from './LifecycleToolbar';
import { SelectionBar } from './SelectionBar';
import { SortSheet } from './SortSheet';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const isRow = (i: QueryItem | undefined): boolean => i !== undefined && 'row' in i;

/** A row's place in the card of its group: headings split the list into cards. */
function posOf(items: readonly QueryItem[], i: number): CardPos {
  const before = isRow(items[i - 1]);
  const after = isRow(items[i + 1]);
  return before ? (after ? 'middle' : 'last') : after ? 'first' : 'only';
}

export function LifecycleScreen({ kind }: { kind: ViewKind }): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const goBack = useGoBack('/(tabs)/chats');
  const view = SECTION_VIEWS[kind];
  const [query, setQuery] = React.useState<ChatQuery>({ section: view.section });
  const [selection, setSelection] = React.useState<Selection>(NO_SELECTION);
  const [sheet, setSheet] = React.useState<'filter' | 'sort' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const {
    rows,
    total,
    loadMore,
    loading,
    error,
    moreError,
    retry: ask,
  } = useChatQuery(viewQuery(kind, query));
  const { view: load, retry } = useRetryView(
    { hasValue: total !== null, pending: loading, error },
    ask,
  );
  const sort = sortOfView(kind, query);
  const selectable = view.bulk.length > 0;
  const count = selectedCount(selection);
  const selecting = selectable && count > 0;

  // A new query selects different chats, so what was picked no longer applies.
  const change = (q: ChatQuery): void => {
    setQuery(q);
    setSelection(NO_SELECTION);
  };

  React.useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelection(NO_SELECTION);
      return true;
    });
    return () => sub.remove();
  }, [selecting]);

  const items = React.useMemo(() => withHeadings(rows, sort.by, Date.now()), [rows, sort.by]);

  const act = async (action: BulkAction): Promise<void> => {
    setBusy(true);
    const done = await bulkChats(action, targetOf(selection, viewQuery(kind, query)));
    setBusy(false);
    if (done) setSelection(NO_SELECTION);
  };

  const { icon, empty } = LIFECYCLE_SCREENS[kind];
  const narrowed = query.text !== undefined || query.filters !== undefined;
  const none = narrowed ? EMPTY_STATES.chatSearch : empty;

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper, paddingBottom: insets.bottom }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.sm }}>
        <Pressable
          onPress={goBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={{ padding: space.sm }}
        >
          <ChevronLeft size={24} color={colors.ink2} />
        </Pressable>
        <Text style={{ ...typography.screenTitle, color: colors.ink }}>{view.title}</Text>
      </View>
      <LifecycleToolbar
        kind={kind}
        query={query}
        total={total}
        onChange={change}
        onFilter={() => setSheet('filter')}
        onSort={() => setSheet('sort')}
      />
      {load !== 'shown' ? (
        <NotLoaded view={load} error={error} onRetry={retry} />
      ) : total === 0 ? (
        <EmptyState icon={icon} title={none.title} body={none.body} />
      ) : (
        <FlatList
          testID={`lifecycle-list-${kind}`}
          data={items}
          keyExtractor={(item) => ('head' in item ? item.head : item.row.chat.chatId)}
          renderItem={({ item, index }) => {
            if ('head' in item) return <ProjectHeader label={item.label} />;
            const { chat } = item.row;
            const startSelecting = (): void => setSelection(toggle(NO_SELECTION, chat.chatId));
            return (
              <ChatRowItem
                chatId={chat.chatId}
                fallback={chat}
                position={posOf(items, index)}
                {...(kind === 'snoozed' ? { trailing: compactTime(chat.snoozedUntil!) } : {})}
                {...(selecting
                  ? {
                      selection: {
                        checked: isSelected(selection, chat.chatId),
                        onToggle: () => setSelection(toggle(selection, chat.chatId)),
                      },
                    }
                  : selectable
                    ? { onLongPress: startSelecting }
                    : {})}
              />
            );
          }}
          onEndReached={loadMore}
          onEndReachedThreshold={1}
          ListFooterComponent={
            moreError !== null ? (
              <NotLoaded error={`Couldn’t load more chats: ${moreError}`} onRetry={retry} />
            ) : undefined
          }
        />
      )}
      {selecting ? (
        <SelectionBar
          count={count}
          total={total ?? 0}
          all={selection.mode === 'all'}
          actions={view.bulk}
          busy={busy}
          onSelectAll={() => setSelection(selectAll(total ?? 0))}
          onAction={(a) => void act(a)}
          onClear={() => setSelection(NO_SELECTION)}
        />
      ) : null}
      {sheet === 'filter' ? (
        <FilterSheet kind={kind} query={query} onChange={change} onClose={() => setSheet(null)} />
      ) : null}
      {sheet === 'sort' ? (
        <SortSheet
          sorts={view.sorts}
          sort={sort}
          onChange={(next) => change({ ...query, sort: next })}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </View>
  );
}
