// The agent's task list as the user's to change (spec/02 § Task list): the status dot cycles
// pending → in progress → done, the text is tap-to-edit, × deletes, and a trailing field queues new
// ones into a local draft that the agent only hears about when the user taps Done. Every edit sends
// the whole list, optimistically.

import React, { type ReactElement } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Circle, CircleCheck, CircleDot, Plus, X } from 'lucide-react-native';
import type { TodoItem } from '@patch/wire';
import type { ChatRow } from '../../../../stores/types';
import { NEXT_TODO_STATUS, TODO_STATUS_LABEL, writeTodos } from '../../../../lib/chatMeta';
import { space, textMin, useTheme } from '../../../../lib/theme';
import { useTaskDraftStore } from '../../../../stores/taskDraftStore';
import { InlineEditText } from './InlineEditText';

function StatusIcon({ status, color }: { status: TodoItem['status']; color: string }) {
  if (status === 'completed') return <CircleCheck size={16} color={color} />;
  if (status === 'in_progress') return <CircleDot size={16} color={color} />;
  return <Circle size={16} color={color} />;
}

const rowStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: space.sm,
  paddingVertical: space.xs,
} as const;

export function TasksDetail({ row }: { row: ChatRow }): ReactElement {
  const colors = useTheme();
  const saved = useTaskDraftStore((s) => s.drafts[row.chatId]);
  const saveDraft = useTaskDraftStore((s) => s.set);
  const newTask = saved?.typed ?? '';
  const draft = saved?.queued ?? [];
  const setNewTask = (typed: string): void => saveDraft(row.chatId, { queued: draft, typed });
  const setDraft = (queued: string[]): void => saveDraft(row.chatId, { queued, typed: newTask });
  const todos = row.todos;
  const commit = (next: TodoItem[]): void => void writeTodos(row.chatId, next);

  const addTask = (): void => {
    const text = newTask.trim();
    if (text === '') return;
    saveDraft(row.chatId, { queued: [...draft, text], typed: '' });
  };

  const release = (): void => {
    const typed = newTask.trim();
    const queued = typed === '' ? draft : [...draft, typed];
    if (queued.length === 0) return;
    saveDraft(row.chatId, { queued: [], typed: '' });
    commit([...todos, ...queued.map((text) => ({ text, status: 'pending' as const }))]);
  };

  return (
    <View testID="task-bar-list">
      {todos.map((t, i) => {
        const struck = t.status === 'completed';
        return (
          <View key={`${i}-${t.text}`} testID="task-row" style={rowStyle}>
            <Pressable
              testID="task-status-btn"
              accessibilityRole="button"
              accessibilityLabel={`Task ${TODO_STATUS_LABEL[t.status]}, mark ${
                TODO_STATUS_LABEL[NEXT_TODO_STATUS[t.status]]
              }`}
              onPress={() =>
                commit(
                  todos.map((x, j) => (j === i ? { ...x, status: NEXT_TODO_STATUS[x.status] } : x)),
                )
              }
              hitSlop={8}
            >
              <StatusIcon
                status={t.status}
                color={t.status === 'in_progress' ? colors.leaf : colors.ink3}
              />
            </Pressable>
            <InlineEditText
              testID="task-text"
              editLabel="Edit task"
              value={t.text}
              onCommit={(text) => commit(todos.map((x, j) => (j === i ? { ...x, text } : x)))}
              textStyle={{
                color: struck ? colors.ink3 : colors.ink,
                fontSize: textMin,
                textDecorationLine: struck ? 'line-through' : 'none',
              }}
            />
            <Pressable
              testID="task-delete-btn"
              accessibilityRole="button"
              accessibilityLabel="Delete task"
              onPress={() => commit(todos.filter((_, j) => j !== i))}
              hitSlop={8}
            >
              <X size={14} color={colors.ink3} />
            </Pressable>
          </View>
        );
      })}
      {draft.map((text, i) => (
        <View key={`draft-${i}-${text}`} testID="task-draft-row" style={rowStyle}>
          <Circle size={16} color={colors.ink3} />
          <Text style={{ flex: 1, color: colors.ink3, fontSize: textMin }}>{text}</Text>
          <Pressable
            testID="task-draft-delete-btn"
            accessibilityRole="button"
            accessibilityLabel="Remove queued task"
            onPress={() => setDraft(draft.filter((_, j) => j !== i))}
            hitSlop={8}
          >
            <X size={14} color={colors.ink3} />
          </Pressable>
        </View>
      ))}
      <View style={rowStyle}>
        <Plus size={16} color={colors.ink3} />
        <TextInput
          testID="task-add-input"
          accessibilityLabel="Add task"
          placeholder="Add task"
          placeholderTextColor={colors.ink3}
          value={newTask}
          onChangeText={setNewTask}
          onSubmitEditing={addTask}
          returnKeyType="done"
          style={{ flex: 1, padding: 0, color: colors.ink, fontSize: textMin }}
        />
        {draft.length > 0 || newTask.trim() !== '' ? (
          <Pressable
            testID="task-draft-done"
            accessibilityRole="button"
            accessibilityLabel="Done"
            onPress={release}
            hitSlop={8}
          >
            <Text style={{ color: colors.ink, fontSize: textMin }}>Done</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
