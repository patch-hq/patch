// Tasks — the pieces shared by the sidebar's Tasks view and the chat row menu
// (spec/14 § Tasks view): "Move to task…" and the prompts that
// create and rename areas and tasks. Every change is one `tasks.op`; the list
// comes back as `tasks.state`.

import { ListTodo } from 'lucide-react';
import type { ContextMenuItem } from './ContextMenu.js';
import { choose, type ChoiceOption } from '../stores/choiceStore.js';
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

/** Move a chat to a task, chosen in the choice modal (spec/14 § Tasks view). */
export async function moveChatToTask(chatId: string, chatLabel: string): Promise<void> {
  const { areas, tasks } = useTasksStore.getState();
  const current = tasks.find((t) => t.chatIds.includes(chatId));
  const nameOf = new Map(areas.map((a) => [a.id, a.name]));
  const options: ChoiceOption[] = [];
  for (const a of areas) {
    for (const t of tasks.filter((x) => x.areaId === a.id)) {
      options.push({
        id: t.id,
        label: t.name,
        section: nameOf.get(a.id) ?? '',
        current: t.id === current?.id,
      });
    }
  }
  const picked = await choose({
    title: 'Move to task',
    subtitle: chatLabel,
    options,
    search: { placeholder: 'Find or name a task', createLabel: (q) => `New task “${q}”` },
    addLabel: 'New task…',
    actions: current !== undefined ? [{ id: 'take-out', label: 'Take out of task' }] : [],
  });
  if (picked === null) return;
  if (picked.kind === 'action') {
    sendTaskOp({ kind: 'chat.assign', chatId, taskId: null });
    return;
  }
  if (picked.kind === 'option') {
    if (picked.id !== current?.id) sendTaskOp({ kind: 'chat.assign', chatId, taskId: picked.id });
    return;
  }
  const name =
    picked.kind === 'create'
      ? picked.name
      : await useUiStore
          .getState()
          .prompt({ title: 'New task', placeholder: 'Task name', confirmLabel: 'Create' });
  if (name === null) return;
  const id = createTask(name, null);
  if (id !== null) sendTaskOp({ kind: 'chat.assign', chatId, taskId: id });
}

/** The row context menu's `Move to task…` (only while the switch is on). */
export function moveToTaskItem(chatId: string, chatLabel: string): ContextMenuItem {
  return {
    id: 'move-to-task',
    label: 'Move to task…',
    icon: <ListTodo size={14} aria-hidden />,
    run: () => void moveChatToTask(chatId, chatLabel),
  };
}
