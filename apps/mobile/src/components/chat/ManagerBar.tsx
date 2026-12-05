import React from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import type { ChatRow } from '../../stores/types';
import { space, typography, useTheme } from '../../lib/theme';
import { toggleDisabled } from '../../lib/chatMeta';
import { ManagerOptions } from '../settings/PreferenceSections';

/**
 * Top of the Manager chat (spec/06 § Auto manager): the Auto manager switch and
 * a collapsed panel with the Manager's options, the same sections as Settings → Manager.
 */
export function ManagerBar({
  chatId,
  row,
}: {
  chatId: string;
  row: ChatRow | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const auto = !(row?.disabled ?? false);
  return (
    <View
      testID="manager-bar"
      style={{
        backgroundColor: colors.paperRaised,
        borderBottomWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: space.md,
          paddingVertical: space.xs,
        }}
      >
        <Pressable
          testID="manager-options-toggle"
          onPress={() => setOpen((o) => !o)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm }}
        >
          <Chevron size={16} color={colors.ink} />
          <Text style={{ ...typography.body, color: colors.ink }}>Options</Text>
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={{ ...typography.body, color: colors.ink, marginRight: space.sm }}>
            Auto manager
          </Text>
          <Switch
            testID="manager-auto"
            accessibilityLabel="Auto manager"
            value={auto}
            onValueChange={() => void toggleDisabled(chatId)}
            trackColor={{ false: colors.divider, true: colors.leafSoft }}
            thumbColor={auto ? colors.leaf : colors.paper}
          />
        </View>
      </View>
      {open ? (
        <ScrollView
          testID="manager-options-panel"
          nestedScrollEnabled
          style={{ maxHeight: 360 }}
          contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: space.md }}
        >
          <ManagerOptions />
        </ScrollView>
      ) : null}
    </View>
  );
}
