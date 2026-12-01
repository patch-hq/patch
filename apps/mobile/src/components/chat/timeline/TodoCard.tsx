import React from 'react';
import { Check } from 'lucide-react-native';
import { Text, View } from 'react-native';
import type { TodoCardItem } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../../lib/theme';

const TODO_STATUS_LABEL: Record<TodoCardItem['status'], string> = {
  pending: 'pending',
  in_progress: 'in progress',
  completed: 'completed',
};

// A marker per step: dashed ring pending, solid ring in progress, filled tick done.
export function TodoCard({ items }: { items: TodoCardItem[] }): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="todo-card"
      style={{
        backgroundColor: colors.paperRaised,
        borderColor: colors.lineSoft,
        borderWidth: 1,
        borderRadius: radii.lg,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        marginBottom: space.sm,
        gap: space.sm,
      }}
    >
      {items.map((t, i) => (
        <View
          key={i}
          testID="todo-card-item"
          accessible
          accessibilityLabel={`${t.text}, ${TODO_STATUS_LABEL[t.status]}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
        >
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
          <Text
            style={{
              ...typography.body,
              color: t.status === 'completed' ? colors.ink3 : colors.ink,
              flexShrink: 1,
            }}
          >
            {t.text}
          </Text>
        </View>
      ))}
    </View>
  );
}
