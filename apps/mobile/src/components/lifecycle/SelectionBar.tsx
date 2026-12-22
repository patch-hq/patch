// The bar over a lifecycle screen's selection (spec/15 ## Lifecycle screens): how
// many chats are picked, "Select all N" for the whole query, the bulk actions the
// view offers, and Clear.
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { BULK_ACTION_LABELS, type BulkAction } from '@patch/wire';
import { useLinkDown } from '@patch/client';
import { space, typography, useTheme } from '../../lib/theme';

export function SelectionBar({
  count,
  total,
  all,
  actions,
  busy,
  onSelectAll,
  onAction,
  onClear,
}: {
  count: number;
  total: number;
  all: boolean;
  actions: readonly BulkAction[];
  busy: boolean;
  onSelectAll: () => void;
  onAction: (a: BulkAction) => void;
  onClear: () => void;
}): React.ReactElement {
  const colors = useTheme();
  // Every chat of a query is counted by the server; a picked few are changes the phone holds.
  const needsServer = useLinkDown() && all;
  const text = { ...typography.label, color: colors.ink };
  return (
    <View
      testID="selection-bar"
      style={{
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
        gap: space.sm,
        backgroundColor: colors.paperRaised,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Text testID="selection-count" style={{ ...text, flex: 1 }}>
          {count.toLocaleString('en-GB')} selected
        </Text>
        {all || total <= count ? null : (
          <Pressable testID="select-all" accessibilityRole="button" onPress={onSelectAll}>
            <Text style={{ ...text, color: colors.leaf }}>
              Select all {total.toLocaleString('en-GB')}
            </Text>
          </Pressable>
        )}
        <Pressable testID="selection-clear" accessibilityRole="button" onPress={onClear}>
          <Text style={{ ...text, color: colors.ink3 }}>Clear</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', gap: space.lg }}>
        {actions.map((a) => (
          <Pressable
            key={a}
            testID={`bulk-${a}`}
            accessibilityRole="button"
            disabled={busy || count === 0 || needsServer}
            onPress={() => onAction(a)}
          >
            <Text
              style={{
                ...text,
                color: a === 'delete' ? colors.red : colors.leaf,
                opacity: needsServer ? 0.4 : 1,
              }}
            >
              {BULK_ACTION_LABELS[a]}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
