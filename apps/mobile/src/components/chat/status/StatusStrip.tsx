import React, { type ReactElement } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Eye, Layers, type LucideIcon } from 'lucide-react-native';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import type { StatusItem } from './types';

/** The sheet sections a count opens. */
export const BACKGROUND = 'background';
export const ARTIFACTS = 'artifact';

/** The look of one thing on the strip. */
export const stripChip = (raised: string) =>
  ({
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs + 2,
    minHeight: 36,
    paddingHorizontal: space.md,
    borderRadius: radii.radius,
    backgroundColor: raised,
  }) as const;

function AboutChip({ item, onPress }: { item: StatusItem; onPress: () => void }): ReactElement {
  const colors = useTheme();
  const Icon = item.icon;
  const tone = item.warn ? colors.waiting : colors.ink2;
  return (
    <Pressable
      testID={`status-chip-${item.id}`}
      accessibilityRole="button"
      accessibilityLabel={item.summary}
      onPress={onPress}
      style={[stripChip(colors.paperRaised), { maxWidth: 220, flexShrink: 1 }]}
    >
      <Icon size={14} color={tone} />
      <Text numberOfLines={1} style={{ ...typography.meta, flexShrink: 1, color: tone }}>
        {item.summary}
      </Text>
      {item.count !== undefined ? (
        <Text style={{ ...typography.meta, color: colors.ink3, fontVariant: ['tabular-nums'] }}>
          {item.count}
        </Text>
      ) : null}
    </Pressable>
  );
}

function CountChip({
  id,
  label,
  icon: Icon,
  n,
  onPress,
}: {
  id: string;
  label: string;
  icon: LucideIcon;
  n: number;
  onPress: () => void;
}): ReactElement | null {
  const colors = useTheme();
  if (n === 0) return null;
  return (
    <Pressable
      testID={`status-chip-${id}`}
      accessibilityRole="button"
      accessibilityLabel={`${n} ${label}`}
      onPress={onPress}
      style={stripChip(colors.paperRaised)}
    >
      <Icon size={14} color={colors.ink2} />
      <Text style={{ ...typography.meta, color: colors.ink2, fontVariant: ['tabular-nums'] }}>
        {n}
      </Text>
    </Pressable>
  );
}

/**
 * One row: the goal; the counts of background work and of artifacts and pads; then what the chat is about,
 * scrolling when it does not fit.
 */
export function StatusStrip({
  goal,
  about,
  backgroundCount,
  artifactCount,
  onOpen,
}: {
  goal: React.ReactNode;
  about: StatusItem[];
  backgroundCount: number;
  artifactCount: number;
  /** Opens the sheet at a section. */
  onOpen: (section: string) => void;
}): ReactElement {
  return (
    <View
      testID="status-strip"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.md,
        marginBottom: space.sm,
      }}
    >
      {goal}
      <CountChip
        id={BACKGROUND}
        label="running in the background"
        icon={Eye}
        n={backgroundCount}
        onPress={() => onOpen(BACKGROUND)}
      />
      <CountChip
        id={ARTIFACTS}
        label="artifacts and pads"
        icon={Layers}
        n={artifactCount}
        onPress={() => onOpen(ARTIFACTS)}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexShrink: 1 }}
        contentContainerStyle={{ gap: space.sm }}
      >
        {about.map((item) => (
          <AboutChip key={item.id} item={item} onPress={() => onOpen(item.id)} />
        ))}
      </ScrollView>
    </View>
  );
}
