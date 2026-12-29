// Search, filter and sort for a lifecycle screen, with the filters in force as
// removable chips and how many chats the query matches (spec/15 ## Lifecycle
// screens). A search goes out when submitted, or at once when cleared.
import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { SlidersHorizontal, X } from 'lucide-react-native';
import {
  SECTION_VIEWS,
  activeFilters,
  sortLabel,
  sortOfView,
  withoutFilter,
  type ChatQuery,
  type ViewKind,
} from '@patch/wire';
import { useOptionLabel } from '../../lib/filterOptions';
import { radii, space, typography, useTheme } from '../../lib/theme';

export function LifecycleToolbar({
  kind,
  query,
  total,
  onChange,
  onFilter,
  onSort,
}: {
  kind: ViewKind;
  query: ChatQuery;
  total: number | null;
  onChange: (q: ChatQuery) => void;
  onFilter: () => void;
  onSort: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const label = useOptionLabel();
  const [typed, setTyped] = React.useState(query.text ?? '');
  const title = SECTION_VIEWS[kind].title.toLowerCase();
  const chips = activeFilters(query, Date.now(), label);
  const search = (text: string): void => {
    const { text: _old, ...rest } = query;
    onChange(text.trim() === '' ? rest : { ...rest, text });
  };
  return (
    <View style={{ paddingHorizontal: space.md, gap: space.sm, paddingBottom: space.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <TextInput
          testID="lifecycle-search"
          accessibilityLabel={`Search ${title} chats`}
          placeholder={`Search ${title} chats`}
          placeholderTextColor={colors.ink3}
          value={typed}
          returnKeyType="search"
          onChangeText={(t) => {
            setTyped(t);
            if (t.trim() === '' && query.text !== undefined) search('');
          }}
          onSubmitEditing={() => search(typed)}
          style={{
            ...typography.body,
            flex: 1,
            color: colors.ink,
            paddingVertical: space.sm,
            paddingHorizontal: space.md,
            borderRadius: radii.radius,
            backgroundColor: colors.paperRaised,
          }}
        />
        <Pressable
          testID="lifecycle-filter"
          accessibilityRole="button"
          accessibilityLabel="Filter"
          hitSlop={8}
          onPress={onFilter}
          style={{ padding: space.sm }}
        >
          <SlidersHorizontal size={20} color={chips.length > 0 ? colors.leaf : colors.ink2} />
        </Pressable>
      </View>
      {chips.length === 0 ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
          {chips.map((c) => (
            <Pressable
              key={c.key}
              testID={`chip-${c.key}`}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${c.label} filter`}
              onPress={() => onChange(withoutFilter(query, c.key))}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.xs,
                paddingHorizontal: space.sm,
                paddingVertical: space.xs,
                borderRadius: radii.pill,
                backgroundColor: colors.accentTint,
              }}
            >
              <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink2 }}>
                {c.label}: {c.value}
              </Text>
              <X size={12} color={colors.ink3} />
            </Pressable>
          ))}
        </View>
      )}
      <Pressable testID="lifecycle-sort" accessibilityRole="button" onPress={onSort}>
        <Text style={{ ...typography.meta, color: colors.ink3 }}>
          {total === null
            ? ''
            : `${total.toLocaleString('en-GB')} ${total === 1 ? 'chat' : 'chats'} · `}
          {sortLabel(sortOfView(kind, query))} ▾
        </Text>
      </Pressable>
    </View>
  );
}
