import { useMemo, type JSX } from 'react';
import { MessageSquare } from 'lucide-react';
import { projectLabel } from '../../lib/projectLabel.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatRowView } from '../SidebarChatRow.js';
import { DraftsSection } from '../SidebarDrafts.js';
import { RecentFolders } from '../SidebarRecentFolders.js';
import { TasksList } from '../TasksList.js';
import { ProjectSection, StatusSection } from './ListSections.js';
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

/** The active chats: pinned, drafts, then the groups, and recent projects. */
export function ChatList({ model }: { model: SidebarModel }): JSX.Element {
  const {
    grouped,
    view,
    grouping,
    statusGroups,
    tasksView,
    pinnedShown,
    collapsed,
    attentionOnly,
  } = model;
  const hydrated = useChatStore((s) => s.hydrated);
  const hasChats = useHasChats();
  const loading = useChatStore((s) => !s.hydrated && Object.keys(s.chats).length === 0);
  const projectsManual = useUiStore(
    (s) => (s.groupSort === 'same-as-chats' ? s.chatSort : s.groupSort) === 'manual',
  );
  const forgotten = useUiStore((s) => s.forgottenFolders);
  const forgetFolder = useUiStore((s) => s.forgetFolder);
  const toggleCollapsed = useUiStore((s) => s.toggleFolderCollapsed);
  const presenceHosts = usePresenceStore((s) => s.hosts);
  const hostNames = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(presenceHosts).flatMap(([id, h]) =>
          h.host?.hostName ? [[id, h.host.hostName]] : [],
        ),
      ),
    [presenceHosts],
  );
  const projectOf = (c: { folder: string; hostId: string }): string =>
    projectLabel(c.folder, c.hostId, view.folders, hostNames);

  return (
    <>
      {!loading && pinnedShown.length > 0 ? (
        <section className="sb-pinned" data-testid="pinned-section">
          {pinnedShown.map((c) => (
            <ChatRowView key={c.chatId} row={c} pinned />
          ))}
          <div className="pinned-div" />
        </section>
      ) : null}
      {attentionOnly ? null : <DraftsSection />}
      {loading ? <Skeleton /> : null}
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
          renderUnsortedRow={(c) => <ChatRowView key={c.chatId} row={c} project={projectOf(c)} />}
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
      {attentionOnly ? null : (
        <RecentFolders
          folders={grouped.recentFolders.filter(
            // A bare path is a forget saved before recents were per host: it
            // forgot that path wherever it lived.
            (f) => !forgotten.includes(f.key) && !forgotten.includes(f.folder),
          )}
          shownProjects={view.folders}
          hostNames={hostNames}
          onForget={forgetFolder}
        />
      )}
    </>
  );
}
