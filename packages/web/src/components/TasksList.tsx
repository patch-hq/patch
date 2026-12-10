// TasksList — the sidebar's Tasks grouping (spec/14 § Tasks view): the active
// chats drawn under the user's areas and tasks instead of their projects.
// Everything here is presentation of `tasks.state` plus the ops for editing it;
// the chat rows themselves come from the caller so every row tool stays intact.

import { useEffect, useRef, useState, type DragEvent, type JSX, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Check, MoreHorizontal, Plus } from 'lucide-react';
import type { ChatRow } from '../stores/types.js';
import type { TaskGroup, TasksView } from '../lib/chatGroups.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { createTask } from './taskMenu.js';
import { newTaskId, sendTaskOp, useTasksStore } from '../stores/tasksStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { newChatForTask } from '../lib/newChat.js';

/** Collapse keys share the project headers' remembered list. */
export const areaKey = (id: string): string => `tasks:area:${id}`;
export const UNSORTED_KEY = 'tasks:unsorted';

/** An input that takes a name in place: ⏎ commits, Esc or a blank ⏎ cancels. */
function InlineName({
  placeholder,
  testId,
  onCommit,
  onCancel,
}: {
  placeholder: string;
  testId: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <input
      ref={ref}
      className="task-input"
      data-testid={testId}
      placeholder={placeholder}
      aria-label={placeholder}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const v = e.currentTarget.value.trim();
          if (v === '') onCancel();
          else onCommit(v);
        }
      }}
      onBlur={onCancel}
    />
  );
}

function TaskBlock({
  task,
  areas,
  renderRow,
}: {
  task: TaskGroup;
  areas: ReadonlyArray<{ id: string; name: string }>;
  renderRow: (row: ChatRow) => ReactNode;
}): JSX.Element {
  const navigate = useNavigate();
  const pending = useTasksStore((s) => s.pending[task.id]);
  const done = pending !== undefined;
  const menu = useContextMenu();
  const [dropOver, setDropOver] = useState(false);

  const items = (): ContextMenuItem[] => [
    {
      id: 'rename',
      label: 'Rename',
      icon: null,
      run: () =>
        void useUiStore
          .getState()
          .prompt({ title: 'Rename task', initialValue: task.name, confirmLabel: 'Rename' })
          .then((name) => {
            if (name !== null && name.trim() !== '' && name.trim() !== task.name) {
              sendTaskOp({ kind: 'task.rename', id: task.id, name: name.trim() });
            }
          }),
    },
    {
      id: 'move-area',
      label: 'Move to area',
      icon: null,
      run: () => undefined,
      submenu: areas.map((a) => ({
        id: `area-${a.id}`,
        label: a.name,
        icon: null,
        current: a.id === task.areaId,
        run: () => {
          if (a.id !== task.areaId) sendTaskOp({ kind: 'task.move', id: task.id, areaId: a.id });
        },
      })),
    },
    {
      id: 'delete',
      label: 'Delete task',
      icon: null,
      danger: true,
      run: () =>
        void useUiStore
          .getState()
          .confirm({
            title: 'Delete task',
            message: `Delete task "${task.name}"? Its chats stay, and move to Unsorted.`,
            confirmLabel: 'Delete',
            danger: true,
          })
          .then((ok) => {
            if (ok) sendTaskOp({ kind: 'task.delete', id: task.id });
          }),
    },
  ];

  const newChat = (): void => {
    void navigate(newChatForTask(task.id));
  };

  return (
    <div className={`task${done ? ' is-done' : ''}`} data-testid={`task-${task.id}`} role="list">
      <div
        className={`task-row${dropOver ? ' drop-target' : ''}`}
        role="listitem"
        data-testid={`task-row-${task.id}`}
        onContextMenu={menu.openAt}
        onDragOver={(e: DragEvent) => {
          if (done || !e.dataTransfer.types.includes('application/x-patch-chat')) return;
          e.preventDefault();
          setDropOver(true);
        }}
        onDragLeave={() => setDropOver(false)}
        onDrop={(e: DragEvent) => {
          setDropOver(false);
          const chatId = e.dataTransfer.getData('application/x-patch-chat');
          if (done || chatId === '') return;
          e.preventDefault();
          sendTaskOp({ kind: 'chat.assign', chatId, taskId: task.id });
        }}
      >
        <button
          type="button"
          className="task-tick"
          data-testid={`task-tick-${task.id}`}
          aria-label={`Tick off ${task.name}`}
          aria-pressed={done}
          disabled={done}
          onClick={() => useTasksStore.getState().tick(task.id)}
        >
          <Check size={11} strokeWidth={3} aria-hidden />
        </button>
        <span className="name" title={task.name}>
          {task.name}
        </span>
        {done ? (
          <span className="row-when">
            {pending.sentAt === null ? (
              <button
                type="button"
                className="undo-chip"
                data-testid={`task-undo-${task.id}`}
                onClick={() => useTasksStore.getState().undo(task.id)}
              >
                Undo
              </button>
            ) : null}
          </span>
        ) : (
          <>
            <span className="row-when task-count" data-testid={`task-count-${task.id}`}>
              {task.rows.length > 0 ? task.rows.length : ''}
            </span>
            <span className="row-tools">
              <button
                type="button"
                className="pin-btn"
                data-testid={`task-new-chat-${task.id}`}
                title="New chat in this task"
                aria-label={`New chat in ${task.name}`}
                onClick={newChat}
              >
                <Plus size={13} aria-hidden />
              </button>
              <button
                type="button"
                className="pin-btn"
                data-testid={`task-more-${task.id}`}
                title="More"
                aria-label="Task actions"
                onClick={menu.openAt}
              >
                <MoreHorizontal size={13} aria-hidden />
              </button>
            </span>
          </>
        )}
      </div>
      <div className="task-chats">
        {task.rows.length > 0 ? (
          task.rows.map((r) => renderRow(r))
        ) : done ? null : (
          <button
            type="button"
            className="task-empty"
            data-testid={`task-empty-${task.id}`}
            onClick={newChat}
          >
            <Plus size={13} aria-hidden />
            <span>New chat</span>
          </button>
        )}
      </div>
      <ContextMenu
        anchor={menu.anchor}
        items={menu.anchor === null ? [] : items()}
        onClose={menu.close}
        label="Task actions"
        testId={`task-menu-${task.id}`}
      />
    </div>
  );
}

function AreaBlock({
  area,
  areas,
  collapsed,
  onToggle,
  renderRow,
}: {
  area: TasksView['areas'][number];
  areas: ReadonlyArray<{ id: string; name: string }>;
  collapsed: boolean;
  onToggle: () => void;
  renderRow: (row: ChatRow) => ReactNode;
}): JSX.Element {
  const menu = useContextMenu();
  const [adding, setAdding] = useState(false);
  const rowCount = area.tasks.reduce((n, t) => n + t.rows.length, 0);
  const items = (): ContextMenuItem[] => [
    {
      id: 'rename',
      label: 'Rename area',
      icon: null,
      run: () =>
        void useUiStore
          .getState()
          .prompt({ title: 'Rename area', initialValue: area.name, confirmLabel: 'Rename' })
          .then((name) => {
            if (name !== null && name.trim() !== '' && name.trim() !== area.name) {
              sendTaskOp({ kind: 'area.rename', id: area.id, name: name.trim() });
            }
          }),
    },
    {
      id: 'delete',
      label: 'Delete area',
      icon: null,
      danger: true,
      run: () => {
        const n = area.tasks.length;
        void useUiStore
          .getState()
          .confirm({
            title: 'Delete area',
            message: `Delete area "${area.name}" and its ${n} ${n === 1 ? 'task' : 'tasks'}? Their chats stay, and move to Unsorted.`,
            confirmLabel: 'Delete',
            danger: true,
          })
          .then((ok) => {
            if (ok) sendTaskOp({ kind: 'area.delete', id: area.id });
          });
      },
    },
  ];
  return (
    <section className="sb-folder task-area" data-testid={`task-area-${area.id}`}>
      <div className="folder-head" onContextMenu={menu.openAt} data-testid={`area-head-${area.id}`}>
        <button
          type="button"
          className="folder-head-toggle"
          data-testid={`area-collapse-${area.id}`}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${area.name}`}
          onClick={onToggle}
        >
          {collapsed ? (
            <ChevronRight size={13} aria-hidden className="folder-head-chev" />
          ) : (
            <ChevronDown size={13} aria-hidden className="folder-head-chev" />
          )}
          <span className="folder-head-label">{area.name}</span>
        </button>
        {collapsed ? (
          <span className="folder-head-count" data-testid={`area-count-${area.id}`}>
            {rowCount}
          </span>
        ) : null}
        <span className="folder-head-actions">
          <button
            type="button"
            className="folder-archive-btn"
            data-testid={`area-add-task-${area.id}`}
            title={`New task in ${area.name}`}
            aria-label={`New task in ${area.name}`}
            onClick={() => {
              if (collapsed) onToggle();
              setAdding(true);
            }}
          >
            <Plus size={13} aria-hidden />
          </button>
        </span>
      </div>
      {collapsed
        ? null
        : area.tasks.map((t) => (
            <TaskBlock key={t.id} task={t} areas={areas} renderRow={renderRow} />
          ))}
      {!collapsed && adding ? (
        <div className="task-row task-new">
          <span className="task-tick" aria-hidden="true" />
          <InlineName
            placeholder="New task"
            testId={`area-new-task-input-${area.id}`}
            onCommit={(name) => {
              setAdding(false);
              createTask(name, area.id);
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      ) : null}
      <ContextMenu
        anchor={menu.anchor}
        items={menu.anchor === null ? [] : items()}
        onClose={menu.close}
        label="Area actions"
        testId={`area-menu-${area.id}`}
      />
    </section>
  );
}

export function TasksList({
  view,
  collapsedFolders,
  toggleCollapsed,
  renderRow,
  renderUnsortedRow,
}: {
  view: TasksView;
  collapsedFolders: string[];
  toggleCollapsed: (key: string) => void;
  renderRow: (row: ChatRow) => ReactNode;
  renderUnsortedRow: (row: ChatRow) => ReactNode;
}): JSX.Element {
  const loadError = useTasksStore((s) => s.loadError);
  const [addingArea, setAddingArea] = useState(false);
  const areaRefs = view.areas.map((a) => ({ id: a.id, name: a.name }));
  const unsortedCollapsed = collapsedFolders.includes(UNSORTED_KEY);
  return (
    <div className="tasks-list" data-testid="tasks-list">
      {loadError !== null ? (
        <div className="empty-hint" data-testid="tasks-load-error">
          Tasks couldn&apos;t be read. The file was set aside on the server.
        </div>
      ) : (
        view.areas.map((a) => (
          <AreaBlock
            key={a.id}
            area={a}
            areas={areaRefs}
            collapsed={collapsedFolders.includes(areaKey(a.id))}
            onToggle={() => toggleCollapsed(areaKey(a.id))}
            renderRow={renderRow}
          />
        ))
      )}
      {loadError === null ? (
        addingArea ? (
          <div className="task-row task-new">
            <InlineName
              placeholder="New area"
              testId="new-area-input"
              onCommit={(name) => {
                setAddingArea(false);
                sendTaskOp({ kind: 'area.create', id: newTaskId('area'), name });
              }}
              onCancel={() => setAddingArea(false)}
            />
          </div>
        ) : (
          <button
            type="button"
            className="add-area"
            data-testid="new-area"
            onClick={() => setAddingArea(true)}
          >
            <Plus size={13} aria-hidden />
            <span>New area</span>
          </button>
        )
      ) : null}
      {view.unsorted.length > 0 ? (
        <section className="sb-folder task-area" data-testid="tasks-unsorted">
          <div className="folder-head">
            <button
              type="button"
              className="folder-head-toggle"
              data-testid="unsorted-collapse"
              aria-expanded={!unsortedCollapsed}
              aria-label={`${unsortedCollapsed ? 'Expand' : 'Collapse'} Unsorted`}
              onClick={() => toggleCollapsed(UNSORTED_KEY)}
            >
              {unsortedCollapsed ? (
                <ChevronRight size={13} aria-hidden className="folder-head-chev" />
              ) : (
                <ChevronDown size={13} aria-hidden className="folder-head-chev" />
              )}
              <span className="folder-head-label">Unsorted</span>
            </button>
            {unsortedCollapsed ? (
              <span className="folder-head-count">{view.unsorted.length}</span>
            ) : null}
          </div>
          {unsortedCollapsed ? null : view.unsorted.map((r) => renderUnsortedRow(r))}
        </section>
      ) : null}
    </div>
  );
}
