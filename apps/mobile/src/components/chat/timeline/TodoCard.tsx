import React from 'react';
import { Check } from 'lucide-react-native';
import { View } from 'react-native';
import type { TodoCardItem } from '@patch/wire';
import { space, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';

const TODO_STATUS_LABEL: Record<TodoCardItem['status'], string> = {
  pending: 'pending',
  in_progress: 'in progress',
  completed: 'completed',
};

/** The agent's task list: a row per step, a marker that is a dashed ring pending, a ring in progress, a tick done. */
export function TodoCard({ items }: { items: TodoCardItem[] }): React.ReactElement {
  const colors = useTheme();
  return (
    <Group testID="todo-card" style={{ marginBottom: space.sm }}>
      {items.map((t, i) => (
        <View
          key={i}
          testID="todo-card-item"
          accessible
          accessibilityLabel={`${t.text}, ${TODO_STATUS_LABEL[t.status]}`}
        >
          <Row
            dense
            titleColor={t.status === 'completed' ? colors.ink3 : colors.ink}
            title={t.text}
            leading={
              <View
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 8,
                  borderWidth: 1.5,
                  borderStyle: t.status === 'pending' ? 'dashed' : 'solid',
                  borderColor: t.status === 'pending' ? colors.ink3 : colors.ink2,
                  backgroundColor: t.status === 'completed' ? colors.ink3 : 'transparent',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {t.status === 'completed' ? (
                  <Check size={10} strokeWidth={3} color={colors.paperRaised} />
                ) : null}
              </View>
            }
          />
        </View>
      ))}
    </Group>
  );
}
