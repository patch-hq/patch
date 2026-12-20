// The Tasks bottom sheets (spec/15 § Tasks grouping), all one Modal driven by a
// small store so the row actions sheet can open "Move to task" from anywhere:
//   task       — long-press a task: Rename, Move to area, Delete task
//   area       — long-press an area: Rename, Delete area
//   move-chat  — "Move to task": open tasks under area labels, the current one
//                ticked, then New task… and Take out of task
// Pages that need a name or a choice replace the actions, as ChatLongPressSheet's
// do, so the sheet never grows taller than the screen.

import React from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, FolderInput, Pencil, Plus, Trash2 } from 'lucide-react-native';
import { create } from 'zustand';
import { newTaskId, sendTaskOp, useTasksStore } from '@patch/client';
import { fonts, radii, space, typography, useTheme } from '../lib/theme';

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

const useSheetStore = create<SheetState>((set) => ({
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

function Row({
  testID,
  icon,
  label,
  onPress,
  destructive,
  current,
}: {
  testID?: string;
  icon?: React.ReactNode;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  current?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: current === true }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
        backgroundColor: pressed ? colors.divider : 'transparent',
      })}
    >
      {icon ? <View style={{ width: 24, marginRight: space.md }}>{icon}</View> : null}
      <Text
        style={{
          flex: 1,
          fontSize: 15,
          fontFamily: current ? fonts.bodyBold : fonts.body,
          color: destructive ? colors.red : colors.ink,
        }}
      >
        {label}
      </Text>
      {current ? <Check size={18} color={colors.leaf} /> : null}
    </Pressable>
  );
}

function SectionLabel({ text }: { text: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      style={{
        ...typography.sectionHeader,
        color: colors.ink3,
        paddingHorizontal: space.lg,
        paddingTop: space.md,
        paddingBottom: 2,
      }}
    >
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
    <View style={{ paddingHorizontal: space.lg }}>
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
      <Row testID={`${testID}-save`} label={saveLabel} onPress={commit} />
    </View>
  );
}

export function TaskSheets(): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const target = useSheetStore((s) => s.target);
  const page = useSheetStore((s) => s.page);
  const close = useSheetStore((s) => s.close);
  const setPage = useSheetStore((s) => s.setPage);
  const areas = useTasksStore((s) => s.areas);
  const tasks = useTasksStore((s) => s.tasks);

  if (target === null) return <Modal visible={false} transparent animationType="fade" />;

  const task = target.kind === 'task' ? tasks.find((t) => t.id === target.taskId) : undefined;
  const area = target.kind === 'area' ? areas.find((a) => a.id === target.areaId) : undefined;
  const currentTask = target.kind === 'move-chat' ? taskOfChat(tasks, target.chatId) : null;

  let title = 'Task';
  let body: React.ReactElement | null = null;

  if (target.kind === 'task') {
    title = task?.name ?? 'Task';
    if (task === undefined) {
      body = null;
    } else if (page === 'rename') {
      body = (
        <NameField
          testID="task-rename-input"
          label="Task name"
          initial={task.name}
          saveLabel="Save name"
          onSubmit={(name) => {
            close();
            if (name !== task.name) sendTaskOp({ kind: 'task.rename', id: task.id, name });
          }}
        />
      );
    } else if (page === 'pick-area') {
      body = (
        <>
          {areas.map((a) => (
            <Row
              key={a.id}
              testID={`task-area-${a.id}`}
              label={a.name}
              current={a.id === task.areaId}
              onPress={() => {
                close();
                if (a.id !== task.areaId)
                  sendTaskOp({ kind: 'task.move', id: task.id, areaId: a.id });
              }}
            />
          ))}
        </>
      );
      title = 'Move to area';
    } else {
      body = (
        <>
          <Row
            testID="task-sheet-rename"
            icon={<Pencil size={18} color={colors.ink2} />}
            label="Rename"
            onPress={() => setPage('rename')}
          />
          <Row
            testID="task-sheet-move"
            icon={<FolderInput size={18} color={colors.ink2} />}
            label="Move to area"
            onPress={() => setPage('pick-area')}
          />
          <Row
            testID="task-sheet-delete"
            icon={<Trash2 size={18} color={colors.red} />}
            label="Delete task"
            destructive
            onPress={() => {
              close();
              sendTaskOp({ kind: 'task.delete', id: task.id });
            }}
          />
        </>
      );
    }
  } else if (target.kind === 'area') {
    title = area?.name ?? 'Area';
    if (area === undefined) {
      body = null;
    } else if (page === 'rename') {
      body = (
        <NameField
          testID="area-rename-input"
          label="Area name"
          initial={area.name}
          saveLabel="Save name"
          onSubmit={(name) => {
            close();
            if (name !== area.name) sendTaskOp({ kind: 'area.rename', id: area.id, name });
          }}
        />
      );
    } else {
      body = (
        <>
          <Row
            testID="area-sheet-rename"
            icon={<Pencil size={18} color={colors.ink2} />}
            label="Rename"
            onPress={() => setPage('rename')}
          />
          <Row
            testID="area-sheet-delete"
            icon={<Trash2 size={18} color={colors.red} />}
            label="Delete area"
            destructive
            onPress={() => {
              close();
              sendTaskOp({ kind: 'area.delete', id: area.id });
            }}
          />
        </>
      );
    }
  } else if (page === 'new-task') {
    title = 'New task';
    body =
      areas.length === 0 ? (
        <Text style={{ ...typography.secondary, color: colors.ink3, paddingHorizontal: space.lg }}>
          Add an area first.
        </Text>
      ) : (
        <NewTaskPage
          areas={areas}
          onCreate={(areaId, name) => {
            const id = newTaskId('task');
            close();
            sendTaskOp({ kind: 'task.create', id, areaId, name });
            sendTaskOp({ kind: 'chat.assign', chatId: target.chatId, taskId: id });
          }}
        />
      );
  } else {
    title = 'Move to task';
    body = (
      <ScrollView style={{ maxHeight: 420 }}>
        {areas.map((a) => {
          const inArea = tasks.filter((t) => t.areaId === a.id);
          if (inArea.length === 0) return null;
          return (
            <View key={a.id}>
              <SectionLabel text={a.name} />
              {inArea.map((t) => (
                <Row
                  key={t.id}
                  testID={`move-task-${t.id}`}
                  label={t.name}
                  current={t.id === currentTask}
                  onPress={() => {
                    close();
                    if (t.id !== currentTask) {
                      sendTaskOp({ kind: 'chat.assign', chatId: target.chatId, taskId: t.id });
                    }
                  }}
                />
              ))}
            </View>
          );
        })}
        <View
          style={{
            borderTopWidth: 1,
            borderColor: colors.lineSoft,
            marginVertical: space.xs,
            marginHorizontal: space.lg,
          }}
        />
        <Row
          testID="move-task-new"
          icon={<Plus size={18} color={colors.ink2} />}
          label="New task…"
          onPress={() => setPage('new-task')}
        />
        {currentTask !== null ? (
          <Row
            testID="move-task-out"
            label="Take out of task"
            onPress={() => {
              close();
              sendTaskOp({ kind: 'chat.assign', chatId: target.chatId, taskId: null });
            }}
          />
        ) : null}
      </ScrollView>
    );
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable style={{ flex: 1, backgroundColor: colors.shade }} onPress={close}>
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={() => {}}
          style={{
            backgroundColor: colors.paperRaised,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            paddingTop: space.md,
            paddingBottom: space.xl + insets.bottom,
          }}
        >
          <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
            <Text
              testID="task-sheet-title"
              numberOfLines={1}
              style={{ ...typography.title, fontSize: 18, color: colors.ink }}
            >
              {title}
            </Text>
          </View>
          {body}
        </Pressable>
      </Pressable>
    </Modal>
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
    <View style={{ paddingHorizontal: space.lg }}>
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
        <View key={a.id} style={{ marginHorizontal: -space.lg, opacity: name === '' ? 0.4 : 1 }}>
          <Row
            testID={`move-task-new-in-${a.id}`}
            label={a.name}
            onPress={() => {
              if (name !== '') onCreate(a.id, name);
            }}
          />
        </View>
      ))}
    </View>
  );
}
