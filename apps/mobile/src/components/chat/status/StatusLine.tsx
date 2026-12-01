import React, { type ReactElement } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { space, useTheme } from '../../../lib/theme';
import type { StatusItem } from './types';

const SMALL = 13;

/** The one slim line: Running under one spinner and count, then an icon per thing about the chat. */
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
        gap: space.lg,
        height: 34,
        paddingHorizontal: space.lg,
        backgroundColor: colors.paperRaised,
        borderBottomWidth: 1,
        borderBottomColor: colors.lineSoft,
      }}
    >
      {runningCount > 0 ? (
        <View
          testID="status-running"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
        >
          {/* The indicator keeps its full layout box when scaled, so it sits in a box its drawn size. */}
          <View style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator
              size="small"
              color={colors.leaf}
              style={{ transform: [{ scale: 0.65 }] }}
            />
          </View>
          <Text style={{ color: colors.leaf, fontSize: SMALL, fontVariant: ['tabular-nums'] }}>
            {runningCount}
          </Text>
        </View>
      ) : null}
      {about.map((item) => {
        const Icon = item.icon;
        return (
          <View
            key={item.id}
            testID={`status-icon-${item.id}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
          >
            <Icon size={16} color={item.warn ? colors.amber : colors.ink3} />
            {item.count !== undefined ? (
              <Text style={{ color: colors.ink3, fontSize: SMALL, fontVariant: ['tabular-nums'] }}>
                {item.count}
              </Text>
            ) : null}
          </View>
        );
      })}
      <View style={{ flex: 1 }} />
      <ChevronDown size={16} color={colors.ink3} />
    </Pressable>
  );
}
