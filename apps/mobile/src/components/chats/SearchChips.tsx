// The search's group chips: "Active 12 · Snoozed 3 …". All on by default; a tap
// leaves a group out of the results (spec/03 § Chat search). At the end, the order
// the results are in, which opens the sort sheet.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import {
  sortLabel,
  type ChatSearchFilter,
  type ChatSearchResponse,
  type SortOrder,
} from '@patch/wire';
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
  sort,
  onSort,
}: {
  counts: ChatSearchResponse['counts'];
  exclude: readonly ChatSearchFilter[];
  onToggle: (filter: ChatSearchFilter) => void;
  sort: SortOrder;
  onSort: () => void;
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
      <Pressable
        testID="chat-search-sort"
        accessibilityRole="button"
        accessibilityLabel={`Sort by: ${sortLabel(sort)}`}
        onPress={onSort}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          marginLeft: 'auto',
          paddingVertical: 6,
          paddingHorizontal: space.md,
          borderRadius: radii.pill,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: colors.paperRaised,
        }}
      >
        <Text style={{ fontSize: 14, fontFamily: fonts.body, color: colors.ink2 }}>
          {sortLabel(sort)}
        </Text>
        <ChevronDown size={14} color={colors.ink2} />
      </Pressable>
    </View>
  );
}
