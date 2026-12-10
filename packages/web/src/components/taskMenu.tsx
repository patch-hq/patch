// Tasks — the pieces shared by the sidebar's Tasks view and the chat row menu
// (spec/14 § Tasks view): the "Move to task" submenu and the prompts that
// create and rename areas and tasks. Every change is one `tasks.op`; the list
// comes back as `tasks.state`.

import { ListTodo } from 'lucide-react';
import type { ContextMenuItem } from './ContextMenu.js';
import { newTaskId, sendTaskOp, useTasksStore } from '../stores/tasksStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

/** Is the Tasks experimental switch on? For code that is not a hook. */
export function tasksOn(): boolean {
  return usePreferencesStore.getState().preferences.experimentalTasks;
}

/** Name of the area a "New task…" creates when there is none yet. */
export const DEFAULT_AREA_NAME = 'Tasks';

/**
 * Create a task from a name, in `areaId` or — when there is no area at all — a
 * new area called `Tasks`. Returns the new task's id, or null when nothing was sent.
 */
export function createTask(name: string, areaId: string | null): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return null;
  let target = areaId;
  if (target === null) {
    const first = useTasksStore.getState().areas[0];
    if (first !== undefined) target = first.id;
  }
  if (target === null) {
    target = newTaskId('area');
    if (!sendTaskOp({ kind: 'area.create', id: target, name: DEFAULT_AREA_NAME })) return null;
  }
  const id = newTaskId('task');
  return sendTaskOp({ kind: 'task.create', id, areaId: target, name: trimmed }) ? id : null;
}

/** The row context menu's `Move to task` (only while the switch is on). */
export function moveToTaskItem(chatId: string): ContextMenuItem {
  const { areas, tasks } = useTasksStore.getState();
  const current = tasks.find((t) => t.chatIds.includes(chatId));
  const nameOf = new Map(areas.map((a) => [a.id, a.name]));
  const choices: ContextMenuItem[] = [];
  for (const a of areas) {
    for (const t of tasks.filter((x) => x.areaId === a.id)) {
      choices.push({
        id: `task-${t.id}`,
        label: t.name,
        icon: null,
        section: nameOf.get(a.id) ?? '',
        current: t.id === current?.id,
        run: () => {
          if (t.id !== current?.id) sendTaskOp({ kind: 'chat.assign', chatId, taskId: t.id });
        },
      });
    }
  }
  choices.push({
    id: 'new-task',
    label: 'New task…',
    icon: null,
    separatorBefore: choices.length > 0,
    run: () =>
      void useUiStore
        .getState()
        .prompt({ title: 'New task', placeholder: 'Task name', confirmLabel: 'Create' })
        .then((name) => {
          if (name === null) return;
          const id = createTask(name, null);
          if (id !== null) sendTaskOp({ kind: 'chat.assign', chatId, taskId: id });
        }),
  });
  if (current !== undefined) {
    choices.push({
      id: 'take-out',
      label: 'Take out of task',
      icon: null,
      run: () => sendTaskOp({ kind: 'chat.assign', chatId, taskId: null }),
    });
  }
  return {
    id: 'move-to-task',
    label: 'Move to task',
    icon: <ListTodo size={14} aria-hidden />,
    run: () => undefined,
    submenu: choices,
  };
}
