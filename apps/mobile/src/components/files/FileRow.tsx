// One row of a Files list (spec/15 § Files): icon, name, a quiet detail, and the marks a file can carry.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check, ChevronRight, File, Folder, type LucideIcon } from 'lucide-react-native';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

export const ROW_HEIGHT = 52;

export interface FileRowProps {
  name: React.ReactNode;
  /** The name read aloud, when `name` is not plain text. */
  label?: string;
  /** Right of the name; a second line instead when `stacked`. */
  detail?: string | undefined;
  kind?: 'file' | 'dir';
  icon?: LucideIcon;
  /** Changed since the last commit. */
  changed?: boolean;
  /** An agent is editing it now. */
  live?: boolean;
  /** The detail goes under the name, and the row is taller. */
  stacked?: boolean;
  /** A chevron: the row opens something with more in it. */
  chevron?: boolean;
  /** The row is the current choice. */
  selected?: boolean;
  onPress(): void;
  testID?: string;
}

export function FileRow(p: FileRowProps): React.ReactElement {
  const colors = useTheme();
  const Icon = p.icon ?? (p.kind === 'dir' ? Folder : File);
  return (
    <Pressable
      testID={p.testID}
      accessibilityRole="button"
      accessibilityLabel={p.label ?? String(p.name)}
      onPress={p.onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        minHeight: p.stacked ? 60 : ROW_HEIGHT,
        paddingHorizontal: space.md + 2,
      }}
    >
      <Icon size={20} color={colors.ink3} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Text
            numberOfLines={1}
            style={{ ...typography.rowTitle, color: colors.ink, flexShrink: 1 }}
          >
            {p.name}
          </Text>
          {p.live ? <Dot color={colors.leaf} testID="file-live" /> : null}
          {p.changed ? <Dot color={colors.waiting} testID="file-changed" /> : null}
        </View>
        {p.stacked && p.detail ? (
          <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3 }}>
            {p.detail}
          </Text>
        ) : null}
      </View>
      {!p.stacked && p.detail ? (
        <Text
          numberOfLines={1}
          style={{
            fontFamily: fonts.body,
            fontSize: textMin - 1,
            color: colors.ink3,
            maxWidth: '45%',
          }}
        >
          {p.detail}
        </Text>
      ) : null}
      {p.chevron ? <ChevronRight size={18} color={colors.ink3} /> : null}
      {p.selected ? <Check size={18} color={colors.leaf} /> : null}
    </Pressable>
  );
}

/** A small coloured dot: the live mark, the changed mark. */
export function Dot({ color, testID }: { color: string; testID?: string }): React.ReactElement {
  return (
    <View
      testID={testID}
      style={{ width: 7, height: 7, borderRadius: radii.pill, backgroundColor: color }}
    />
  );
}
