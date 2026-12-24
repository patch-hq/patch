// The Tasks bottom sheets (spec/15 § Tasks grouping), all one Modal driven by a
// small store so the row actions sheet can open "Move to task" from anywhere:
//   task       — long-press a task: Rename, Move to area, Delete task
//   area       — long-press an area: Rename, Delete area
//   move-chat  — "Move to task": open tasks under area labels, the current one
//                ticked, then New task… and Take out of task
// Pages that need a name or a choice replace the actions, as ChatLongPressSheet's
// do, so the sheet never grows taller than the screen.

import React from 'react';
import { Text, TextInput, View } from 'react-native';
import { FolderInput, Pencil, Plus, Trash2, type LucideIcon } from 'lucide-react-native';
import { createAccountStore } from '@patch/client';
import { newTaskId, sendTaskOp, useTasksStore } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';
import { PressableRow } from './ui/PressableRow';
import { Sheet } from './ui/Sheet';
import { SheetHeader } from './ui/SheetHeader';

type Target =
  | { kind: 'task'; taskId: string }
  | { kind: 'area'; areaId: string }
  | { kind: 'move-chat'; chatId: string };

type Page = 'actions' | 'rename' | 'pick-area' | 'new-task';

interface SheetState {
  target: Target | null;
  page: Page;
  show(target: Target): void;
  close(): void;
  setPage(page: Page): void;
}

const useSheetStore = createAccountStore<SheetState>((set) => ({
  target: null,
  page: 'actions',
  show(target) {
    set({ target, page: 'actions' });
  },
  close() {
    set({ target: null, page: 'actions' });
  },
  setPage(page) {
    set({ page });
  },
}));

export function showTaskSheet(target: Target): void {
  useSheetStore.getState().show(target);
}

export function closeTaskSheet(): void {
  useSheetStore.getState().close();
}

/** Which open task a chat is filed under, if any. */
function taskOfChat(
  tasks: readonly { id: string; chatIds: readonly string[] }[],
  chatId: string,
): string | null {
  return tasks.find((t) => t.chatIds.includes(chatId))?.id ?? null;
}

function SectionLabel({ text }: { text: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text style={{ ...typography.sectionHeader, color: colors.ink3, paddingTop: space.md }}>
      {text}
    </Text>
  );
}

function NameField({
  testID,
  label,
  initial,
  placeholder,
  onSubmit,
  saveLabel,
}: {
  testID: string;
  label: string;
  initial: string;
  placeholder?: string;
  onSubmit: (name: string) => void;
  saveLabel: string;
}): React.ReactElement {
  const colors = useTheme();
  const [value, setValue] = React.useState(initial);
  const commit = (): void => {
    if (value.trim() !== '') onSubmit(value.trim());
  };
  return (
    <View>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={commit}
        autoFocus
        selectTextOnFocus
        placeholder={placeholder}
        placeholderTextColor={colors.ink3}
        returnKeyType="done"
        style={{ ...typography.body, color: colors.ink, paddingVertical: space.sm }}
      />
      <PressableRow testID={`${testID}-save`} label={saveLabel} onPress={commit} />
    </View>
  );
}

interface ActionRow {
  testID: string;
  icon: LucideIcon;
  label: string;
  destructive?: boolean;
  run: () => void;
}

export function TaskSheets(): React.ReactElement | null {
  const colors = useTheme();
  const target = useSheetStore((s) => s.target);
  const page = useSheetStore((s) => s.page);
  const close = useSheetStore((s) => s.close);
  const setPage = useSheetStore((s) => s.setPage);
  const areas = useTasksStore((s) => s.areas);
  const tasks = useTasksStore((s) => s.tasks);

  if (target === null) return null;

  const done = (op: () => void): void => {
    close();
    op();
  };
  const actionRows = (rows: readonly ActionRow[]): React.ReactElement[] =>
    rows.map(({ run, ...row }) => <PressableRow key={row.testID} {...row} onPress={run} />);

  let title = 'Task';
  let body: React.ReactNode = null;

  if (target.kind === 'move-chat') {
    const { chatId } = target;
    const currentTask = taskOfChat(tasks, chatId);
    const assign = (taskId: string | null): void => {
      sendTaskOp({ kind: 'chat.assign', chatId, taskId });
    };
    if (page === 'new-task') {
      title = 'New task';
      body =
        areas.length === 0 ? (
          <Text style={{ ...typography.secondary, color: colors.ink3 }}>Add an area first.</Text>
        ) : (
          <NewTaskPage
            areas={areas}
            onCreate={(areaId, name) =>
              done(() => {
                const id = newTaskId('task');
                sendTaskOp({ kind: 'task.create', id, areaId, name });
                assign(id);
              })
            }
          />
        );
    } else {
      title = 'Move to task';
      body = (
        <>
          {areas.map((a) => {
            const inArea = tasks.filter((t) => t.areaId === a.id);
            if (inArea.length === 0) return null;
            return (
              <View key={a.id}>
                <SectionLabel text={a.name} />
                {inArea.map((t) => (
                  <PressableRow
                    key={t.id}
                    testID={`move-task-${t.id}`}
                    label={t.name}
                    current={t.id === currentTask}
                    onPress={() =>
                      done(() => {
                        if (t.id !== currentTask) assign(t.id);
                      })
                    }
                  />
                ))}
              </View>
            );
          })}
          <PressableRow
            testID="move-task-new"
            icon={Plus}
            label="New task…"
            onPress={() => setPage('new-task')}
          />
          {currentTask !== null ? (
            <PressableRow
              testID="move-task-out"
              label="Take out of task"
              onPress={() => done(() => assign(null))}
            />
          ) : null}
        </>
      );
    }
  } else {
    const isTask = target.kind === 'task';
    const task = target.kind === 'task' ? tasks.find((t) => t.id === target.taskId) : undefined;
    const entity =
      task ?? (target.kind === 'area' ? areas.find((a) => a.id === target.areaId) : undefined);
    const kind = isTask ? 'task' : 'area';
    title = entity?.name ?? (isTask ? 'Task' : 'Area');
    if (entity !== undefined && page === 'rename') {
      body = (
        <NameField
          testID={`${kind}-rename-input`}
          label={isTask ? 'Task name' : 'Area name'}
          initial={entity.name}
          saveLabel="Save name"
          onSubmit={(name) =>
            done(() => {
              if (name !== entity.name)
                sendTaskOp(
                  isTask
                    ? { kind: 'task.rename', id: entity.id, name }
                    : { kind: 'area.rename', id: entity.id, name },
                );
            })
          }
        />
      );
    } else if (task !== undefined && page === 'pick-area') {
      title = 'Move to area';
      body = areas.map((a) => (
        <PressableRow
          key={a.id}
          testID={`task-area-${a.id}`}
          label={a.name}
          current={a.id === task.areaId}
          onPress={() =>
            done(() => {
              if (a.id !== task.areaId)
                sendTaskOp({ kind: 'task.move', id: task.id, areaId: a.id });
            })
          }
        />
      ));
    } else if (entity !== undefined) {
      body = actionRows([
        {
          testID: `${kind}-sheet-rename`,
          icon: Pencil,
          label: 'Rename',
          run: () => setPage('rename'),
        },
        ...(isTask
          ? [
              {
                testID: 'task-sheet-move',
                icon: FolderInput,
                label: 'Move to area',
                run: () => setPage('pick-area'),
              },
            ]
          : []),
        {
          testID: `${kind}-sheet-delete`,
          icon: Trash2,
          label: `Delete ${kind}`,
          destructive: true,
          run: () =>
            done(() =>
              sendTaskOp(
                isTask
                  ? { kind: 'task.delete', id: entity.id }
                  : { kind: 'area.delete', id: entity.id },
              ),
            ),
        },
      ]);
    }
  }

  return (
    <Sheet testID="task-sheet" onClose={close}>
      <SheetHeader testID="task-sheet-title" title={title} />
      {body}
    </Sheet>
  );
}

/** A name, then the area it goes in (one tap per area; the name stays). */
function NewTaskPage({
  areas,
  onCreate,
}: {
  areas: readonly { id: string; name: string }[];
  onCreate: (areaId: string, name: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [value, setValue] = React.useState('');
  const name = value.trim();
  return (
    <View>
      <TextInput
        testID="move-task-new-input"
        accessibilityLabel="Task name"
        value={value}
        onChangeText={setValue}
        autoFocus
        placeholder="Task name"
        placeholderTextColor={colors.ink3}
        returnKeyType="next"
        style={{ ...typography.body, color: colors.ink, paddingVertical: space.sm }}
      />
      <Text style={{ ...typography.sectionHeader, color: colors.ink3, paddingTop: space.sm }}>
        Create in
      </Text>
      {areas.map((a) => (
        <PressableRow
          key={a.id}
          testID={`move-task-new-in-${a.id}`}
          label={a.name}
          disabled={name === ''}
          onPress={() => {
            if (name !== '') onCreate(a.id, name);
          }}
        />
      ))}
    </View>
  );
}
