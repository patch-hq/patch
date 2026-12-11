import { useState, type DragEvent, type JSX } from 'react';
import { Archive, Boxes, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import type { FolderGroup, StatusGroup } from '../../lib/chatGroups.js';
import { openRef } from '../../lib/open.js';
import { newDraft } from '../../model/workspace.js';
import { folderName, projectLabel } from '@patch/wire';
import { useUiStore } from '../../stores/uiStore.js';
import { ProjectSnoozeMenu } from '../ProjectSnoozeMenu.js';
import { ProjectSnoozedRow } from '../ProjectSnoozedRow.js';
import { ChatRowView } from '../SidebarChatRow.js';
import { StatusBadge } from '../StatusBadge.js';
import { archiveAllInProject, archiveProject } from '../SidebarSelection.js';

const FOLDER_DRAG = 'application/x-patch-folder';

function Chevron({ collapsed }: { collapsed: boolean }): JSX.Element {
  const Icon = collapsed ? ChevronRight : ChevronDown;
  return <Icon size={13} aria-hidden className="folder-head-chev" />;
}

/** A status group (grouping by status): one heading per state, its rows beneath. */
export function StatusSection({
  group,
  collapsed,
  projects,
  hostNames,
}: {
  group: StatusGroup;
  collapsed: boolean;
  projects: readonly FolderGroup[];
  hostNames: Record<string, string>;
}): JSX.Element {
  const toggle = useUiStore((s) => s.toggleFolderCollapsed);
  const { key, label, icon, rows } = group;
  return (
    <section className="sb-folder" data-testid={`status-section-${key}`}>
      <div className="folder-head">
        <button
          type="button"
          className="folder-head-toggle"
          data-testid={`status-collapse-${key}`}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${label}`}
          onClick={() => toggle(key)}
        >
          <Chevron collapsed={collapsed} />
          <span className="folder-head-label">{label}</span>
        </button>
        {collapsed ? (
          <span className="folder-head-count" data-testid={`status-count-${key}`}>
            {rows.length}
          </span>
        ) : null}
        <span className="folder-head-badge" data-testid={`status-badge-${key}`}>
          <StatusBadge badge={icon} pendingWake={null} failureReason={null} />
        </span>
      </div>
      {collapsed
        ? null
        : rows.map((c) => (
            <ChatRowView
              key={c.chatId}
              row={c}
              project={projectLabel(c.folder, c.hostId, projects, hostNames)}
            />
          ))}
    </section>
  );
}

/**
 * A project (grouping by project): a heading that folds it, hover actions, its
 * rows, and its snoozed chats as one line. A chat whose folder is not yet known
 * is listed without a heading rather than hidden.
 */
export function ProjectSection({
  group,
  collapsed,
  projects,
  hostNames,
  draggable,
}: {
  group: FolderGroup;
  collapsed: boolean;
  projects: readonly FolderGroup[];
  hostNames: Record<string, string>;
  /** Projects can be dragged into order (manual project sort). */
  draggable: boolean;
}): JSX.Element {
  const toggle = useUiStore((s) => s.toggleFolderCollapsed);
  const [dropOver, setDropOver] = useState(false);
  const { key, hostId, folder, rows, snoozed } = group;
  if (folderName(folder) === '') {
    return (
      <section className="sb-folder" data-testid="folder-section-unfiled">
        {rows.map((c) => (
          <ChatRowView key={c.chatId} row={c} />
        ))}
      </section>
    );
  }
  const name = projectLabel(folder, hostId, projects, hostNames);
  const dragProps = draggable
    ? {
        draggable: true,
        onDragStart: (e: DragEvent) => {
          e.dataTransfer.setData(FOLDER_DRAG, key);
          e.dataTransfer.effectAllowed = 'move';
        },
        onDragOver: (e: DragEvent) => {
          if (!e.dataTransfer.types.includes(FOLDER_DRAG)) return;
          e.preventDefault();
          setDropOver(true);
        },
        onDragLeave: () => setDropOver(false),
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          setDropOver(false);
          const dragKey = e.dataTransfer.getData(FOLDER_DRAG);
          if (dragKey === '' || dragKey === key) return;
          const siblings = projects.filter((f) => folderName(f.folder) !== '').map((f) => f.key);
          if (!siblings.includes(dragKey)) return;
          useUiStore.getState().moveFolderManual(siblings, dragKey, key);
        },
      }
    : {};
  return (
    <section className="sb-folder">
      <div
        className={dropOver ? 'folder-head drop-target' : 'folder-head'}
        title={folder}
        data-folder-key={key}
        data-testid={`folder-head-${key}`}
        {...dragProps}
      >
        <button
          type="button"
          className="folder-head-toggle"
          data-testid={`folder-collapse-${folder}`}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} project ${name}`}
          disabled={projects.length <= 1}
          onClick={() => toggle(key)}
        >
          <Chevron collapsed={collapsed} />
          <span className="folder-head-label">{name}</span>
        </button>
        {collapsed ? (
          <span className="folder-head-count" data-testid={`folder-count-${folder}`}>
            {rows.length}
          </span>
        ) : null}
        {/* Archive listed archives these rows; archive all also takes the pinned and
            snoozed chats drawn in their own sections. Snooze reaches that same
            whole-project set. */}
        <span className="folder-head-actions">
          <button
            type="button"
            className="folder-archive-btn"
            data-testid={`folder-new-chat-${folder}`}
            title={`New chat in ${folder}`}
            aria-label={`New chat in project ${name}`}
            onClick={() => openRef({ ...newDraft(), folder, host: hostId })}
          >
            <Plus size={13} aria-hidden />
          </button>
          <button
            type="button"
            className="folder-archive-btn"
            data-testid={`folder-archive-${folder}`}
            title="Archive listed"
            aria-label={`archive project ${name}`}
            onClick={() => archiveProject(name, rows)}
          >
            <Archive size={13} aria-hidden />
          </button>
          <button
            type="button"
            className="folder-archive-btn"
            data-testid={`folder-archive-all-${folder}`}
            title="Archive all"
            aria-label={`archive all in project ${name}`}
            onClick={() => archiveAllInProject(name, folder, hostId)}
          >
            <Boxes size={13} aria-hidden />
          </button>
          <ProjectSnoozeMenu folder={folder} hostId={hostId} name={name} />
        </span>
      </div>
      {collapsed ? null : rows.map((c) => <ChatRowView key={c.chatId} row={c} />)}
      {collapsed ? null : <ProjectSnoozedRow folder={folder} hostId={hostId} rows={snoozed} />}
    </section>
  );
}
