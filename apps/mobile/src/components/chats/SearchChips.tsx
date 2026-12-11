// The search's group chips: "Active 12 · Snoozed 3 …". All on by default; a tap
// leaves a group out of the results (spec/03 § Chat search).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { ChatSearchFilter, ChatSearchResponse } from '@patch/wire';
import { fonts, radii, space, useTheme } from '../../lib/theme';

const GROUPS: { filter: ChatSearchFilter; label: string }[] = [
  { filter: 'active', label: 'Active' },
  { filter: 'snoozed', label: 'Snoozed' },
  { filter: 'archived', label: 'Archived' },
  { filter: 'hidden', label: 'Hidden' },
];

export function SearchChips({
  counts,
  exclude,
  onToggle,
}: {
  counts: ChatSearchResponse['counts'];
  exclude: readonly ChatSearchFilter[];
  onToggle: (filter: ChatSearchFilter) => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="chat-search-chips"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: space.sm,
        paddingHorizontal: space.lg,
        marginBottom: space.sm,
      }}
    >
      {GROUPS.map(({ filter, label }) => {
        const on = !exclude.includes(filter);
        return (
          <Pressable
            key={filter}
            testID={`chat-search-chip-${filter}`}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onToggle(filter)}
            style={{
              paddingVertical: 6,
              paddingHorizontal: space.md,
              borderRadius: radii.pill,
              borderWidth: 1,
              borderColor: on ? colors.accentSoft : colors.divider,
              backgroundColor: on ? colors.accentTint : colors.paperRaised,
            }}
          >
            <Text
              style={{
                fontSize: 14,
                fontFamily: on ? fonts.bodyBold : fonts.body,
                color: on ? colors.leafSoft : colors.ink3,
              }}
            >
              {`${label} ${counts[filter]}`}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
