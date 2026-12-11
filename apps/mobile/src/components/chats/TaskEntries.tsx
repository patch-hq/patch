// The Tasks grouping's part of the Chats tab (spec/15 § Tasks grouping): the
// screen-local state it needs (which areas are folded, which add field is open),
// the input it hands `buildList`, and how each entry it gets back is drawn.

import React from 'react';
import { useRouter } from 'expo-router';
import { folderName } from '@patch/wire';
import { getSectionOpen, setSectionOpen } from '../../lib/sectionCollapse';
import type { TasksInput } from '../../lib/chatList';
import type { TaskListEntry } from '../../lib/tasksGrouping';
import { useChatRow } from '../../stores/chatStore';
import { newTaskId, useTasksStore } from '../../stores/tasksStore';
import { ChatRowItem } from '../ChatRow';
import {
  AddTaskField,
  AreaHeader,
  NewAreaLine,
  TaskChatBox,
  TaskEmptyLine,
  TaskLine,
  TasksNote,
  UnsortedHeader,
} from '../TasksList';

/** An Unsorted chat: the ordinary row, naming its project on the second line. */
function UnsortedRow({ chatId }: { chatId: string }): React.ReactElement | null {
  const row = useChatRow(chatId);
  return row === undefined ? null : (
    <ChatRowItem chatId={chatId} project={folderName(row.folder)} />
  );
}

/** What the grouping reads, and how to draw an entry of it; `input` is null while the grouping is off. */
export function useTasksGrouping(enabled: boolean): {
  input: TasksInput | null;
  render: (entry: TaskListEntry) => React.ReactElement;
} {
  const router = useRouter();
  const areas = useTasksStore((s) => s.areas);
  const tasks = useTasksStore((s) => s.tasks);
  const loaded = useTasksStore((s) => s.loaded);
  const loadError = useTasksStore((s) => s.loadError);
  const ticked = useTasksStore((s) => s.ticked);
  const [areaOpenMap, setAreaOpenMap] = React.useState<Record<string, boolean>>({});
  const areaOpen = React.useCallback(
    (id: string): boolean => areaOpenMap[id] ?? getSectionOpen(`area:${id}`, true),
    [areaOpenMap],
  );
  const [unsortedOpen, setUnsortedOpen] = React.useState(() =>
    getSectionOpen('unsortedTasks', true),
  );
  const [addingIn, setAddingIn] = React.useState<string | null>(null);
  const [addingArea, setAddingArea] = React.useState(false);

  const input = React.useMemo<TasksInput | null>(
    () =>
      enabled
        ? { areas, tasks, loaded, loadError, areaOpen, unsortedOpen, ticked, addingIn }
        : null,
    [enabled, areas, tasks, loaded, loadError, areaOpen, unsortedOpen, ticked, addingIn],
  );

  // Stable while the entries it draws stay as they are, so mounted rows do not draw again.
  const render = React.useCallback(
    (e: TaskListEntry): React.ReactElement => {
      const setAreaOpen = (id: string, open: boolean): void => {
        setSectionOpen(`area:${id}`, open);
        setAreaOpenMap((m) => ({ ...m, [id]: open }));
      };
      const newChatIn = (taskId: string): void =>
        router.push({ pathname: '/new-chat', params: { taskId } });
      switch (e.kind) {
        case 'area':
          return (
            <AreaHeader
              area={e.area}
              open={e.open}
              onToggle={() => setAreaOpen(e.area.id, !e.open)}
              onAdd={() => {
                if (!e.open) setAreaOpen(e.area.id, true);
                setAddingIn(e.area.id);
              }}
            />
          );
        case 'task':
          return (
            <TaskLine
              task={e.task}
              count={e.count}
              ticked={e.ticked}
              onNewChat={() => newChatIn(e.task.id)}
            />
          );
        case 'task-chat':
          return (
            <TaskChatBox ticked={e.ticked}>
              <ChatRowItem chatId={e.chatId} />
            </TaskChatBox>
          );
        case 'task-empty':
          return <TaskEmptyLine task={e.task} onNewChat={() => newChatIn(e.task.id)} />;
        case 'add-task':
          return (
            <AddTaskField
              onDone={(name) => {
                setAddingIn(null);
                if (name !== null) {
                  useTasksStore
                    .getState()
                    .send({ kind: 'task.create', id: newTaskId('task'), areaId: e.areaId, name });
                }
              }}
            />
          );
        case 'new-area':
          return (
            <NewAreaLine
              adding={addingArea}
              onStart={() => setAddingArea(true)}
              onDone={(name) => {
                setAddingArea(false);
                if (name !== null) {
                  useTasksStore
                    .getState()
                    .send({ kind: 'area.create', id: newTaskId('area'), name });
                }
              }}
            />
          );
        case 'unsorted':
          return (
            <UnsortedHeader
              open={e.open}
              onToggle={() => {
                setSectionOpen('unsortedTasks', !e.open);
                setUnsortedOpen(!e.open);
              }}
            />
          );
        case 'unsorted-chat':
          return <UnsortedRow chatId={e.chatId} />;
        case 'tasks-loading':
          return <TasksNote testID="tasks-loading" text="Loading tasks…" />;
        case 'tasks-error':
          return <TasksNote testID="tasks-error" error text={`Tasks unavailable: ${e.message}`} />;
      }
    },
    [router, addingArea],
  );

  return { input, render };
}
