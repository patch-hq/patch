// The drawn pieces of the Tasks grouping (spec/15 § Tasks grouping): an area's
// header, a task's line, the quiet "+ New chat", the "New task" line and its
// inline field, "+ New area", the Unsorted header and the drag's drop slot. The
// Chats tab lays them out (`buildTaskEntries`); the chats themselves are the
// ordinary row cards. A long-press arms a drag (chats/TaskDrag.tsx); these
// draw the lit target block and the faded hole the dragged thing leaves.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Check, Plus } from 'lucide-react-native';
import type { TaskArea, TaskItem } from '@patch/wire';
import { useTasksStore } from '../stores/tasksStore';
import { useTaskDragStore } from '../stores/taskDragStore';
import { fonts, radii, space, typography, useTheme } from '../lib/theme';
import { armDrag } from './chats/TaskDrag';
import { showTaskSheet } from './TaskSheets';

/** Chats sit this far in under their task's name. */
const TASK_CHAT_INDENT = 34;
/** Area headers and the new-area field: a header you can read, not a caption. */
const AREA_TITLE = { ...typography.sectionHeader, fontSize: 18, lineHeight: 24 } as const;
/** Empty space under the new-area field, so there is somewhere to tap off it. */
const NEW_AREA_ROOM = 64;

/** A long-press must hold this long before it arms a drag (or opens the sheet on lift). */
export const LONG_PRESS_MS = 350;

/** This thing is the one being dragged: its place shows a faded hole. */
export function useIsDragged(kind: 'chat' | 'task' | 'area', id: string): boolean {
  return useTaskDragStore((s) => s.drag?.subject.kind === kind && s.drag.subject.id === id);
}

/** A dragged chat would land in this task (null: Unsorted): the whole block lights up. */
function useIsLit(taskId: string): boolean {
  return useTaskDragStore((s) => {
    const t = s.drag?.target;
    return t?.kind === 'chat-into' && t.taskId === taskId;
  });
}

/** The faded dashed hole a dragged row leaves behind. */
export function DragHole({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  if (!active) return <>{children}</>;
  return (
    <View testID="drag-hole" style={{ opacity: 0.35 }}>
      {children}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 8,
          right: 8,
          top: 0,
          bottom: 0,
          borderWidth: 1.5,
          borderStyle: 'dashed',
          borderColor: colors.inkFaint,
          borderRadius: 12,
        }}
      />
    </View>
  );
}

/** A task's rows as one lit block while a chat is over it: tint, 2px leaf outline, radius 16. */
function LitBlock({
  lit,
  first,
  last,
  children,
}: {
  lit: boolean;
  first: boolean;
  last: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  if (!lit) return <>{children}</>;
  return (
    <View
      testID="task-lit"
      style={{
        marginHorizontal: 8,
        backgroundColor: colors.accentTint,
        borderColor: colors.leaf,
        borderLeftWidth: 2,
        borderRightWidth: 2,
        borderTopWidth: first ? 2 : 0,
        borderBottomWidth: last ? 2 : 0,
        borderTopLeftRadius: first ? 16 : 0,
        borderTopRightRadius: first ? 16 : 0,
        borderBottomLeftRadius: last ? 16 : 0,
        borderBottomRightRadius: last ? 16 : 0,
      }}
    >
      {children}
    </View>
  );
}

/** The dashed slot opened where a drop would land, named for what is carried. */
export function DropSlot({
  variant,
  label,
}: {
  variant: 'chat' | 'task' | 'area';
  label: string;
}): React.ReactElement {
  const colors = useTheme();
  // A chat's slot is the last row of its task's lit block (none: it is Unsorted's).
  const inTask = useTaskDragStore((s) => {
    const t = s.drag?.target;
    return t?.kind === 'chat-into' && t.taskId !== null;
  });
  const slot = (
    <View
      testID={`drop-slot-${variant}`}
      style={{
        marginHorizontal: space.lg,
        marginBottom: 8,
        height: 46,
        justifyContent: 'center',
        paddingLeft: variant === 'task' ? 50 : space.lg,
        borderWidth: 2,
        borderStyle: 'dashed',
        borderColor: colors.leaf,
        borderRadius: 10,
        backgroundColor: `${colors.leaf}0f`,
        opacity: 0.7,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          fontSize: variant === 'area' ? 14 : 16,
          fontFamily: variant === 'chat' ? fonts.body : fonts.bodyBold,
          color: colors.leaf,
        }}
      >
        {label}
      </Text>
    </View>
  );
  if (variant !== 'chat') return slot;
  return (
    <LitBlock lit={inTask} first={false} last>
      <View style={{ paddingLeft: inTask ? TASK_CHAT_INDENT - 10 : space.lg }}>{slot}</View>
    </LitBlock>
  );
}

export function AreaHeader({
  area,
  open,
  onToggle,
}: {
  area: TaskArea;
  open: boolean;
  onToggle: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const dragged = useIsDragged('area', area.id);
  return (
    <DragHole active={dragged}>
      <View
        testID={`area-${area.id}`}
        style={{
          paddingLeft: space.lg,
          paddingRight: space.lg,
          paddingTop: space.lg,
          paddingBottom: space.sm,
        }}
      >
        <Pressable
          testID={`area-toggle-${area.id}`}
          onPress={onToggle}
          onLongPress={() =>
            armDrag({
              subject: { kind: 'area', id: area.id },
              label: area.name,
              openSheet: () => showTaskSheet({ kind: 'area', areaId: area.id }),
            })
          }
          delayLongPress={LONG_PRESS_MS}
          accessibilityRole="button"
        >
          <Text numberOfLines={1} style={{ ...AREA_TITLE, color: colors.ink3 }}>
            {`${area.name} ${open ? '▾' : '▸'}`}
          </Text>
        </Pressable>
      </View>
    </DragHole>
  );
}

export function TaskLine({
  task,
  count,
  ticked,
  last,
  onNewChat,
}: {
  task: TaskItem;
  count: number;
  ticked: boolean;
  /** No rows follow it in its block. */
  last: boolean;
  onNewChat: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const tick = useTasksStore((s) => s.tick);
  const undo = useTasksStore((s) => s.undo);
  const dragged = useIsDragged('task', task.id);
  const lit = useIsLit(task.id);
  return (
    <DragHole active={dragged}>
      <LitBlock lit={lit} first last={last}>
        <Pressable
          testID={`task-${task.id}`}
          onLongPress={() =>
            armDrag({
              subject: { kind: 'task', id: task.id },
              label: task.name,
              openSheet: () => showTaskSheet({ kind: 'task', taskId: task.id }),
            })
          }
          delayLongPress={LONG_PRESS_MS}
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
              <Text
                style={{ ...typography.meta, fontFamily: fonts.bodyMedium, color: colors.ink2 }}
              >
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
                <Plus size={24} color={colors.ink3} />
              </Pressable>
            </>
          )}
        </Pressable>
      </LitBlock>
    </DragHole>
  );
}

/** A task's chats, stepped in; greyed once the task is ticked. */
export function TaskChatBox({
  taskId,
  ticked,
  last,
  children,
}: {
  taskId: string;
  ticked: boolean;
  /** The block's last row (no slot follows). */
  last: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const lit = useIsLit(taskId);
  const dragged = useIsDragged('task', taskId);
  return (
    <DragHole active={dragged}>
      <LitBlock lit={lit} first={false} last={last}>
        <View style={{ paddingLeft: TASK_CHAT_INDENT, opacity: ticked ? 0.45 : 1 }}>
          {children}
        </View>
      </LitBlock>
    </DragHole>
  );
}

/** A task with no open chats: a quiet line that starts one. */
export function TaskEmptyLine({
  task,
  last,
  onNewChat,
}: {
  task: TaskItem;
  last: boolean;
  onNewChat: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const lit = useIsLit(task.id);
  const dragged = useIsDragged('task', task.id);
  return (
    <DragHole active={dragged}>
      <LitBlock lit={lit} first={false} last={last}>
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
              paddingTop: space.sm + 2,
              paddingBottom: space.sm,
              paddingHorizontal: 2,
            }}
          >
            <Plus size={24} color={colors.ink3} />
            <Text style={{ fontSize: 15, fontFamily: fonts.body, color: colors.ink3 }}>
              New chat
            </Text>
          </Pressable>
        </View>
      </LitBlock>
    </DragHole>
  );
}

/** The ghost task ending an open area: a dashed circle with a +, then "New task". */
export function NewTaskLine({
  areaId,
  onStart,
}: {
  areaId: string;
  onStart: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={`task-new-${areaId}`}
      accessibilityRole="button"
      accessibilityLabel="New task"
      onPress={onStart}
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
          borderStyle: 'dashed',
          borderColor: colors.inkFaint,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Plus size={14} color={colors.ink3} />
      </View>
      <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.body, color: colors.ink3 }}>
        New task
      </Text>
    </Pressable>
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

/** "+ New area": header level under a hairline, so it never reads as another task; a name field once tapped. */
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
  // The line stays mounted between adds, so each add starts from an empty field.
  React.useEffect(() => {
    if (!adding) return;
    finished.current = false;
    setValue('');
  }, [adding]);
  return (
    <View
      testID="area-new-line"
      style={{
        marginHorizontal: space.lg,
        marginTop: space.md,
        marginBottom: space.xs,
        paddingTop: space.md,
        paddingBottom: adding ? NEW_AREA_ROOM : space.xs,
        borderTopWidth: 1,
        borderTopColor: colors.lineSoft,
      }}
    >
      {adding ? (
        <View style={{ gap: space.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Plus size={24} color={colors.ink3} />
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
              style={{ flex: 1, paddingVertical: 0, ...AREA_TITLE, color: colors.ink }}
            />
          </View>
          <Pressable
            testID="area-add-save"
            accessibilityRole="button"
            onPress={finish}
            style={{
              alignItems: 'center',
              paddingVertical: space.md,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.lineSoft,
            }}
          >
            <Text style={{ ...typography.sectionHeader, color: colors.ink }}>Save</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable testID="area-new" accessibilityRole="button" onPress={onStart}>
          <Text style={{ ...AREA_TITLE, color: colors.ink3 }}>+ New area</Text>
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
      <Text style={{ ...AREA_TITLE, color: colors.ink3 }}>{`Unsorted ${open ? '▾' : '▸'}`}</Text>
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
