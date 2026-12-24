// The Tasks grouping's part of the Chats tab (spec/15 § Tasks grouping): the
// screen-local state it needs (which areas are folded, which add field is open),
// the input it hands `buildList`, and how each entry it gets back is drawn.

import React from 'react';
import { useRouter } from 'expo-router';
import { folderName } from '@patch/wire';
import { getSectionOpen, setSectionOpen } from '../../lib/sectionCollapse';
import type { TasksInput } from '../../lib/chatList';
import { taskEntryKey, type TaskListEntry } from '../../lib/tasksGrouping';
import { useChatRow, newTaskId, sendTaskOp, usePushWait, useTasksStore } from '@patch/client';
import { useTaskDragStore } from '../../stores/taskDragStore';
import { deriveChatTitle } from '../../lib/labels';
import { ChatRowItem } from '../ChatRow';
import { showChatLongPressSheet } from '../ChatLongPressSheet';
import {
  AddTaskField,
  AreaHeader,
  DragHole,
  DropSlot,
  NewAreaLine,
  NewTaskLine,
  TaskChatBox,
  TaskEmptyLine,
  TaskLine,
  TasksNote,
  UnsortedHeader,
  useIsDragged,
} from '../TasksList';
import { armDrag, DragZone } from './TaskDrag';

/**
 * A chat's ordinary row (in a task or Unsorted): a long-press arms a drag, and
 * lifting without moving opens the usual actions sheet.
 */
function DragChatRow({
  chatId,
  project,
}: {
  chatId: string;
  project?: string;
}): React.ReactElement | null {
  const row = useChatRow(chatId);
  const dragged = useIsDragged('chat', chatId);
  const rowRef = React.useRef(row);
  rowRef.current = row;
  const onLongPress = React.useCallback((): void => {
    const r = rowRef.current;
    if (r === undefined) return;
    armDrag({
      subject: { kind: 'chat', id: chatId },
      label: deriveChatTitle(r),
      openSheet: () => showChatLongPressSheet(r),
    });
  }, [chatId]);
  if (row === undefined) return null;
  return (
    <DragHole active={dragged}>
      <ChatRowItem
        chatId={chatId}
        onLongPress={onLongPress}
        {...(project === undefined ? {} : { project })}
      />
    </DragHole>
  );
}

/** An Unsorted chat: the ordinary row, naming its project on the second line. */
function UnsortedRow({ chatId }: { chatId: string }): React.ReactElement | null {
  const row = useChatRow(chatId);
  return row === undefined ? null : (
    <DragChatRow chatId={chatId} project={folderName(row.folder)} />
  );
}

/** What the grouping reads, and how to draw an entry of it; `input` is null while the grouping is off. */
function TasksLoading(): React.ReactElement {
  return <TasksNote testID="tasks-loading" text={usePushWait('Loading tasks…')} />;
}

export function useTasksGrouping(enabled: boolean): {
  input: TasksInput | null;
  render: (entry: TaskListEntry) => React.ReactElement;
} {
  const router = useRouter();
  const areas = useTasksStore((s) => s.areas);
  const tasks = useTasksStore((s) => s.tasks);
  const loaded = useTasksStore((s) => s.loaded);
  const loadError = useTasksStore((s) => s.loadError);
  const pending = useTasksStore((s) => s.pending);
  const [areaOpenMap, setAreaOpenMap] = React.useState<Record<string, boolean>>({});
  const areaOpen = React.useCallback(
    (id: string): boolean => areaOpenMap[id] ?? getSectionOpen(`area:${id}`, true),
    [areaOpenMap],
  );
  const [unsortedOpen, setUnsortedOpen] = React.useState(() =>
    getSectionOpen('unsortedTasks', true),
  );
  const drag = useTaskDragStore((s) => s.drag);
  const [addingIn, setAddingIn] = React.useState<string | null>(null);
  const [addingArea, setAddingArea] = React.useState(false);

  const input = React.useMemo<TasksInput | null>(
    () =>
      enabled
        ? {
            areas,
            tasks,
            loaded,
            loadError,
            areaOpen,
            unsortedOpen,
            pending,
            addingIn,
            ...(drag === null
              ? {}
              : { drag: { kind: drag.subject.kind, label: drag.label, target: drag.target } }),
          }
        : null,
    [enabled, areas, tasks, loaded, loadError, areaOpen, unsortedOpen, pending, addingIn, drag],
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
            <DragZone zoneKey={taskEntryKey(e)} kind="area" areaId={e.area.id}>
              <AreaHeader
                area={e.area}
                open={e.open}
                onToggle={() => setAreaOpen(e.area.id, !e.open)}
              />
            </DragZone>
          );
        case 'task':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="task" taskId={e.task.id}>
              <TaskLine
                task={e.task}
                count={e.count}
                ticked={e.ticked}
                last={e.last}
                onNewChat={() => newChatIn(e.task.id)}
              />
            </DragZone>
          );
        case 'task-chat':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="task-chat" taskId={e.taskId}>
              <TaskChatBox taskId={e.taskId} ticked={e.ticked} last={e.last}>
                <DragChatRow chatId={e.chatId} />
              </TaskChatBox>
            </DragZone>
          );
        case 'task-empty':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="task-empty" taskId={e.task.id}>
              <TaskEmptyLine task={e.task} last={e.last} onNewChat={() => newChatIn(e.task.id)} />
            </DragZone>
          );
        case 'new-task':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="new-task" areaId={e.areaId}>
              <NewTaskLine areaId={e.areaId} onStart={() => setAddingIn(e.areaId)} />
            </DragZone>
          );
        case 'add-task':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="new-task" areaId={e.areaId}>
              <AddTaskField
                onDone={(name) => {
                  setAddingIn(null);
                  if (name !== null) {
                    sendTaskOp({
                      kind: 'task.create',
                      id: newTaskId('task'),
                      areaId: e.areaId,
                      name,
                    });
                  }
                }}
              />
            </DragZone>
          );
        case 'drop-slot':
          return <DropSlot variant={e.variant} label={e.label} />;
        case 'new-area':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="new-area">
              <NewAreaLine
                adding={addingArea}
                onStart={() => setAddingArea(true)}
                onDone={(name) => {
                  setAddingArea(false);
                  if (name !== null) {
                    sendTaskOp({ kind: 'area.create', id: newTaskId('area'), name });
                  }
                }}
              />
            </DragZone>
          );
        case 'unsorted':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="unsorted">
              <UnsortedHeader
                open={e.open}
                onToggle={() => {
                  setSectionOpen('unsortedTasks', !e.open);
                  setUnsortedOpen(!e.open);
                }}
              />
            </DragZone>
          );
        case 'unsorted-chat':
          return (
            <DragZone zoneKey={taskEntryKey(e)} kind="unsorted-chat">
              <UnsortedRow chatId={e.chatId} />
            </DragZone>
          );
        case 'tasks-loading':
          return <TasksLoading />;
        case 'tasks-error':
          return <TasksNote testID="tasks-error" error text={`Tasks unavailable: ${e.message}`} />;
      }
    },
    [router, addingArea],
  );

  return { input, render };
}
