import React, { type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { Spinner } from '../../ui/Spinner';
import type { StatusItem } from './types';

/** One card row: Running under one spinner and count, then an icon per thing about the chat. */
export function StatusLine({
  runningCount,
  about,
  onPress,
}: {
  runningCount: number;
  about: StatusItem[];
  onPress: () => void;
}): ReactElement {
  const colors = useTheme();
  const label = [
    runningCount > 0 ? `${runningCount} running` : null,
    ...about.map((i) => i.summary),
  ]
    .filter((s) => s !== null)
    .join(', ');
  return (
    <Pressable
      testID="status-line"
      accessibilityRole="button"
      accessibilityLabel={`Chat status: ${label}`}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        minHeight: 44,
        marginHorizontal: space.md,
        marginBottom: space.sm,
        paddingHorizontal: space.md,
        backgroundColor: colors.paperRaised,
        borderRadius: radii.lg,
      }}
    >
      {runningCount > 0 ? (
        <View
          testID="status-running"
          style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs }}
        >
          <Spinner color={colors.leaf} />
          <Text style={{ ...typography.meta, color: colors.leaf, fontVariant: ['tabular-nums'] }}>
            {runningCount} running
          </Text>
        </View>
      ) : null}
      {about.map((item) => {
        const Icon = item.icon;
        return (
          <View
            key={item.id}
            testID={`status-icon-${item.id}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs }}
          >
            <Icon size={16} color={item.warn ? colors.amber : colors.ink3} />
            {item.count !== undefined ? (
              <Text
                style={{ ...typography.meta, color: colors.ink3, fontVariant: ['tabular-nums'] }}
              >
                {item.count}
              </Text>
            ) : null}
          </View>
        );
      })}
      <View style={{ flex: 1 }} />
      <ChevronRight size={16} color={colors.ink3} />
    </Pressable>
  );
}
