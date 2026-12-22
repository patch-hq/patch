import { useMemo, type JSX } from 'react';
import { MessageSquare } from 'lucide-react';
import { useChatStore, useLinkDown, useListViewStore } from '@patch/client';
import { useHostNames } from '@patch/client';
import { loadChatIndex, useChatIndexError } from '../../lib/chatIndex.js';
import { useProjectLabel } from '../../lib/useProjectLabel.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatRowView } from '../SidebarChatRow.js';
import { DraftsSection } from '../SidebarDrafts.js';
import { TasksList, areaKey, useTaskDrag } from '../TasksList.js';
import { ProjectSection, StatusSection } from './ListSections.js';
import { NEEDS_YOU_KEY } from '../../lib/chatGroups.js';
import { useHasChats, type SidebarModel } from './useSidebarView.js';

const SKELETON_WIDTHS = [62, 84, 48, 70, 56];

// Grey bars at row height, no copy: until `GET /api/chats` lands the list is
// arriving, not empty (spec/14 § "loading is drawn, not implied").
function Skeleton(): JSX.Element {
  return (
    <div className="browse-skeleton" data-testid="sidebar-skeleton">
      {SKELETON_WIDTHS.map((w, i) => (
        <span key={i} className="browse-skeleton-line" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

/** The active chats: those that need the user, pinned, drafts, then the groups. */
export function ChatList({ model }: { model: SidebarModel }): JSX.Element {
  const { view, grouping, statusGroups, tasksView, pinnedShown, collapsed, attentionOnly } = model;
  const hydrated = useChatStore((s) => s.hydrated);
  const hasChats = useHasChats();
  const linkDown = useLinkDown();
  const loadError = useChatIndexError((s) => s.message);
  const loading = useChatStore((s) => !s.hydrated && Object.keys(s.chats).length === 0);
  const projectsManual = useListViewStore(
    (s) => (s.groupSort === 'same-as-chats' ? s.chatSort : s.groupSort) === 'manual',
  );
  const toggleCollapsed = useUiStore((s) => s.toggleFolderCollapsed);
  const hostNames = useHostNames();
  const projectOf = useProjectLabel();
  // The tasks the Tasks grouping draws: those in expanded areas (an area drag folds them all, briefly).
  const dragKind = useTaskDrag((s) => s.drag?.kind);
  const drawnTaskIds = useMemo(
    () =>
      tasksView === null
        ? null
        : new Set(
            tasksView.areas
              .filter((a) => dragKind === 'area' || !collapsed.includes(areaKey(a.id)))
              .flatMap((a) => a.tasks.map((t) => t.id)),
          ),
    [tasksView, collapsed, dragKind],
  );

  return (
    <>
      {!loading && model.needsYou.length > 0 ? (
        <StatusSection
          group={{
            key: NEEDS_YOU_KEY,
            label: 'Needs you',
            icon: 'permission',
            rows: model.needsYou,
          }}
          collapsed={model.needsYouCollapsed}
          projects={model.grouped.folders}
          hostNames={hostNames}
        />
      ) : null}
      {!loading && pinnedShown.length > 0 ? (
        <section className="sb-pinned" data-testid="pinned-section">
          {pinnedShown.map((c) => (
            <ChatRowView key={c.chatId} row={c} pinned />
          ))}
          <div className="pinned-div" />
        </section>
      ) : null}
      {attentionOnly ? null : (
        <DraftsSection {...(drawnTaskIds === null ? {} : { drawnTaskIds })} />
      )}
      {loading && !linkDown && loadError === null ? <Skeleton /> : null}
      {loading && !linkDown && loadError !== null ? (
        <div className="sb-empty" data-testid="sidebar-error">
          <span>{loadError}</span>
          <button
            type="button"
            className="btn"
            data-testid="sidebar-retry"
            onClick={() => void loadChatIndex().catch(() => undefined)}
          >
            Retry
          </button>
        </div>
      ) : null}
      {loading && linkDown ? (
        <p className="sb-empty" data-testid="sidebar-opens-online">
          Opens when you're back online
        </p>
      ) : null}
      {!loading && hydrated && !hasChats && !attentionOnly ? (
        <div className="sb-empty" data-testid="sidebar-empty">
          <MessageSquare size={36} strokeWidth={1.5} aria-hidden />
          <span>No chats yet</span>
        </div>
      ) : null}
      {!loading && model.attentionEmpty ? (
        <div className="empty-hint" data-testid="attention-empty">
          Nothing needs attention.
        </div>
      ) : null}
      {!loading && grouping === 'status'
        ? statusGroups.map((g) => (
            <StatusSection
              key={g.key}
              group={g}
              collapsed={collapsed.includes(g.key)}
              projects={view.folders}
              hostNames={hostNames}
            />
          ))
        : null}
      {!loading && tasksView !== null ? (
        <TasksList
          view={tasksView}
          collapsedFolders={collapsed}
          toggleCollapsed={toggleCollapsed}
          renderRow={(c) => <ChatRowView key={c.chatId} row={c} />}
          renderUnsortedRow={(c) => (
            <ChatRowView key={c.chatId} row={c} project={projectOf(c.folder, c.hostId)} />
          )}
        />
      ) : null}
      {!loading && grouping === 'project'
        ? view.folders.map((g) => (
            <ProjectSection
              key={g.key}
              group={g}
              collapsed={collapsed.includes(g.key)}
              projects={view.folders}
              hostNames={hostNames}
              draggable={projectsManual}
            />
          ))
        : null}
    </>
  );
}
