// The drawn pieces of the Tasks grouping (spec/15 § Tasks grouping): an area's
// header, a task's line, the quiet "+ New chat", the inline add-task field,
// "+ New area" and the Unsorted header. The Chats tab lays them out
// (`buildTaskEntries`); the chats themselves are the ordinary row cards.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Check, Plus } from 'lucide-react-native';
import type { TaskArea, TaskItem } from '@patch/wire';
import { useTasksStore } from '../stores/tasksStore';
import { fonts, radii, space, typography, useTheme } from '../lib/theme';
import { showTaskSheet } from './TaskSheets';

/** Chats sit this far in under their task's name. */
export const TASK_CHAT_INDENT = 34;

export function AreaHeader({
  area,
  open,
  onToggle,
  onAdd,
}: {
  area: TaskArea;
  open: boolean;
  onToggle: () => void;
  onAdd: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID={`area-${area.id}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: space.lg,
        paddingTop: space.lg,
        paddingBottom: space.sm,
      }}
    >
      <Pressable
        testID={`area-toggle-${area.id}`}
        onPress={onToggle}
        onLongPress={() => showTaskSheet({ kind: 'area', areaId: area.id })}
        accessibilityRole="button"
        style={{ flex: 1, minWidth: 0 }}
      >
        <Text numberOfLines={1} style={{ ...typography.sectionHeader, color: colors.ink3 }}>
          {`${area.name} ${open ? '▾' : '▸'}`}
        </Text>
      </Pressable>
      <Pressable
        testID={`area-add-${area.id}`}
        onPress={onAdd}
        accessibilityRole="button"
        accessibilityLabel={`Add a task to ${area.name}`}
        hitSlop={8}
        style={{ paddingHorizontal: space.lg }}
      >
        <Plus size={18} color={colors.ink3} />
      </Pressable>
    </View>
  );
}

export function TaskLine({
  task,
  count,
  ticked,
  onNewChat,
}: {
  task: TaskItem;
  count: number;
  ticked: boolean;
  onNewChat: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const tick = useTasksStore((s) => s.tick);
  const undo = useTasksStore((s) => s.undo);
  return (
    <Pressable
      testID={`task-${task.id}`}
      onLongPress={() => showTaskSheet({ kind: 'task', taskId: task.id })}
      disabled={ticked}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        minHeight: 44,
      }}
    >
      <Pressable
        testID={`task-tick-${task.id}`}
        accessibilityRole="checkbox"
        accessibilityLabel={`Tick off ${task.name}`}
        accessibilityState={{ checked: ticked }}
        hitSlop={10}
        disabled={ticked}
        onPress={() => tick(task.id)}
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          borderWidth: 1.5,
          borderColor: ticked ? colors.leaf : colors.ink3,
          backgroundColor: ticked ? colors.leaf : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {ticked ? <Check size={13} color={colors.onAccent} strokeWidth={3} /> : null}
      </Pressable>
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 16,
          lineHeight: 22,
          fontFamily: ticked ? fonts.body : fonts.bodyBold,
          color: ticked ? colors.ink3 : colors.ink,
          textDecorationLine: ticked ? 'line-through' : 'none',
        }}
      >
        {task.name}
      </Text>
      {ticked ? (
        <Pressable
          testID={`task-undo-${task.id}`}
          accessibilityRole="button"
          onPress={() => undo(task.id)}
          style={{
            paddingVertical: 2,
            paddingHorizontal: space.md,
            borderRadius: radii.pill,
            borderWidth: 1,
            borderColor: colors.divider,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Text style={{ ...typography.meta, fontFamily: fonts.bodyMedium, color: colors.ink2 }}>
            Undo
          </Text>
        </Pressable>
      ) : (
        <>
          {count > 0 ? (
            <Text
              testID={`task-count-${task.id}`}
              style={{ ...typography.meta, color: colors.ink3 }}
            >
              {count}
            </Text>
          ) : null}
          <Pressable
            testID={`task-new-chat-${task.id}`}
            accessibilityRole="button"
            accessibilityLabel={`New chat in ${task.name}`}
            hitSlop={10}
            onPress={onNewChat}
            style={{ paddingLeft: space.xs }}
          >
            <Plus size={18} color={colors.ink3} />
          </Pressable>
        </>
      )}
    </Pressable>
  );
}

/** A task's chats, stepped in; greyed once the task is ticked. */
export function TaskChatBox({
  ticked,
  children,
}: {
  ticked: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <View style={{ paddingLeft: TASK_CHAT_INDENT, opacity: ticked ? 0.45 : 1 }}>{children}</View>
  );
}

/** A task with no open chats: a quiet line that starts one. */
export function TaskEmptyLine({
  task,
  onNewChat,
}: {
  task: TaskItem;
  onNewChat: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ paddingLeft: TASK_CHAT_INDENT }}>
      <Pressable
        testID={`task-empty-${task.id}`}
        accessibilityRole="button"
        onPress={onNewChat}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          marginHorizontal: space.lg,
          marginBottom: space.sm,
          paddingVertical: space.sm,
          paddingHorizontal: space.md,
        }}
      >
        <Plus size={18} color={colors.ink3} />
        <Text style={{ fontSize: 15, fontFamily: fonts.body, color: colors.ink3 }}>New chat</Text>
      </Pressable>
    </View>
  );
}

/** The inline "add a task" field at the end of an area: Done creates it, a blank one cancels. */
export function AddTaskField({
  onDone,
}: {
  onDone: (name: string | null) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [value, setValue] = React.useState('');
  const finished = React.useRef(false);
  // Done and losing focus both end the field; only the first counts.
  const finish = (): void => {
    if (finished.current) return;
    finished.current = true;
    onDone(value.trim() === '' ? null : value.trim());
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingHorizontal: space.lg,
        minHeight: 44,
      }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          borderWidth: 1.5,
          borderColor: colors.ink3,
        }}
      />
      <TextInput
        testID="task-add-input"
        accessibilityLabel="New task name"
        autoFocus
        value={value}
        onChangeText={setValue}
        onSubmitEditing={finish}
        onBlur={finish}
        returnKeyType="done"
        placeholder="New task"
        placeholderTextColor={colors.ink3}
        style={{
          flex: 1,
          paddingVertical: 0,
          fontSize: 16,
          fontFamily: fonts.bodyBold,
          color: colors.ink,
        }}
      />
    </View>
  );
}

/** "+ New area": a name field in the same place once tapped. */
export function NewAreaLine({
  adding,
  onStart,
  onDone,
}: {
  adding: boolean;
  onStart: () => void;
  onDone: (name: string | null) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [value, setValue] = React.useState('');
  const finished = React.useRef(false);
  // Done and losing focus both end the field; only the first counts.
  const finish = (): void => {
    if (finished.current) return;
    finished.current = true;
    onDone(value.trim() === '' ? null : value.trim());
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
      }}
    >
      <Plus size={18} color={colors.ink3} />
      {adding ? (
        <TextInput
          testID="area-add-input"
          accessibilityLabel="New area name"
          autoFocus
          value={value}
          onChangeText={setValue}
          onSubmitEditing={finish}
          onBlur={finish}
          returnKeyType="done"
          placeholder="New area"
          placeholderTextColor={colors.ink3}
          style={{ flex: 1, paddingVertical: 0, ...typography.secondary, color: colors.ink }}
        />
      ) : (
        <Pressable
          testID="area-new"
          accessibilityRole="button"
          onPress={onStart}
          style={{ flex: 1 }}
        >
          <Text style={{ ...typography.secondary, color: colors.ink3 }}>New area</Text>
        </Pressable>
      )}
    </View>
  );
}

export function UnsortedHeader({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID="tasks-unsorted"
      onPress={onToggle}
      accessibilityRole="button"
      style={{ paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm }}
    >
      <Text style={{ ...typography.sectionHeader, color: colors.ink3 }}>
        {`Unsorted ${open ? '▾' : '▸'}`}
      </Text>
    </Pressable>
  );
}

export function TasksNote({
  testID,
  text,
  error,
}: {
  testID: string;
  text: string;
  error?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      testID={testID}
      style={{
        ...typography.meta,
        color: error ? colors.red : colors.ink3,
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
      }}
    >
      {text}
    </Text>
  );
}
