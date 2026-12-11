import React, { type ReactElement } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { Spinner } from '../../ui/Spinner';
import type { StatusChip } from './types';

function Chip({ chip, onPress }: { chip: StatusChip; onPress: () => void }): ReactElement {
  const colors = useTheme();
  const running = chip.kind === 'agents';
  const Icon = chip.icon;
  const tone = chip.warn ? colors.amber : running ? colors.leaf : colors.ink2;
  return (
    <Pressable
      testID={`status-chip-${chip.id}`}
      accessibilityRole="button"
      accessibilityLabel={chip.label}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.xs + 2,
        minHeight: 36,
        maxWidth: 220,
        paddingHorizontal: space.md,
        borderRadius: radii.md,
        backgroundColor: running ? colors.accentTint : colors.paperRaised,
      }}
    >
      {running ? (
        <Spinner color={colors.leaf} size={14} />
      ) : Icon ? (
        <Icon size={14} color={chip.kind === 'artifact' ? colors.leaf : tone} />
      ) : null}
      <Text numberOfLines={1} style={{ ...typography.meta, flexShrink: 1, color: tone }}>
        {chip.label}
      </Text>
      {chip.count !== undefined && !running ? (
        <Text style={{ ...typography.meta, color: colors.ink3, fontVariant: ['tabular-nums'] }}>
          {chip.count}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The chat's chips in one row that scrolls; "+N" stays pinned at the end so it is never scrolled away. */
export function StatusStrip({
  chips,
  overflow,
  onOpen,
}: {
  chips: StatusChip[];
  overflow: number;
  /** Opens the sheet at a section. */
  onOpen: (kind: string) => void;
}): ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="status-strip"
      style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.md }}
      >
        {chips.map((chip) => (
          <Chip key={chip.id} chip={chip} onPress={chip.onPress ?? (() => onOpen(chip.kind))} />
        ))}
      </ScrollView>
      {overflow > 0 ? (
        <Pressable
          testID="status-overflow"
          accessibilityRole="button"
          accessibilityLabel={`${overflow} more artifacts`}
          onPress={() => onOpen('artifact')}
          style={{ paddingHorizontal: space.md, minHeight: 36, justifyContent: 'center' }}
        >
          <Text style={{ ...typography.meta, color: colors.ink2 }}>+{overflow}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
