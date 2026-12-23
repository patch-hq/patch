// A menu of actions or choices, opening from the control it belongs to (spec/15 § Popovers).
import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Check, type LucideIcon } from 'lucide-react-native';
import { fonts, space, textMin, useTheme } from '../lib/theme';
import { Popover, type PopoverControl } from './ui/Popover';

export interface AnchoredMenuItem {
  id: string;
  label: string;
  /** One line under the label saying what the action does. */
  detail?: string;
  destructive?: boolean;
  /** Shown greyed and un-pressable — offered for context, not for choosing. */
  disabled?: boolean;
  /** The option currently in force: ticked. */
  selected?: boolean;
  /** Test/automation handle for the row. */
  testID?: string;
  /** Drawn before the label, or after it with `iconAfter` (a Next button's arrow). */
  icon?: LucideIcon;
  iconAfter?: boolean;
}

/** A divider line, a plain group heading, or several items sharing one row at equal widths (a Previous / Next pair). */
export type AnchoredMenuEntry =
  | AnchoredMenuItem
  | { divider: true }
  | { heading: string }
  | { row: AnchoredMenuItem[] };

export function AnchoredMenu({
  of,
  items,
  onSelect,
}: {
  of: PopoverControl;
  items: AnchoredMenuEntry[];
  /** Called with the menu already closed. */
  onSelect: (id: string) => void;
}): React.ReactElement {
  const colors = useTheme();

  // Items without an icon keep their label in the icon column of the others.
  const hasLeadingIcon = items.some((e) => 'icon' in e && e.icon !== undefined && !e.iconAfter);
  const renderItem = (item: AnchoredMenuItem, half: boolean): React.ReactElement => {
    const Icon = item.icon;
    const icon = Icon ? (
      <Icon size={half ? 16 : 18} color={item.disabled ? colors.inkFaint : colors.ink3} />
    ) : null;
    const ink = item.disabled ? colors.inkFaint : item.destructive ? colors.red : colors.ink;
    return (
      <Pressable
        key={item.id}
        testID={item.testID}
        disabled={item.disabled}
        onPress={() => {
          if (item.disabled) return;
          of.close();
          onSelect(item.id);
        }}
        style={({ pressed }) => ({
          flex: half ? 1 : undefined,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: half ? 'center' : undefined,
          gap: space.sm,
          paddingVertical: space.sm,
          paddingHorizontal: space.md,
          backgroundColor: pressed ? colors.accentTint : 'transparent',
        })}
        accessibilityRole="menuitem"
        accessibilityLabel={item.label}
        accessibilityState={{
          disabled: item.disabled === true,
          selected: item.selected === true,
        }}
      >
        {Icon && !item.iconAfter ? icon : null}
        {!Icon && hasLeadingIcon && !half ? <View style={{ width: 18 }} /> : null}
        <View style={half ? undefined : { flexGrow: 1, flexShrink: 1 }}>
          <Text
            numberOfLines={1}
            style={{ color: ink, fontSize: 15, fontFamily: fonts.bodyMedium }}
          >
            {item.label}
          </Text>
          {item.detail ? (
            <Text style={{ color: colors.ink3, fontSize: textMin, fontFamily: fonts.body }}>
              {item.detail}
            </Text>
          ) : null}
        </View>
        {Icon && item.iconAfter ? icon : null}
        {item.selected ? <Check size={16} color={colors.leaf} /> : null}
      </Pressable>
    );
  };

  return (
    <Popover of={of} testID="anchored-menu-card" name="AnchoredMenu" dismissLabel="Dismiss menu">
      <ScrollView
        testID="anchored-menu-scroll"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingVertical: space.xs }}
        showsVerticalScrollIndicator={false}
      >
        {items.map((entry, index) => {
          if ('divider' in entry) {
            return (
              <View
                key={`divider-${index}`}
                style={{
                  borderTopWidth: 1,
                  borderColor: colors.lineSoft,
                  marginVertical: space.xs,
                  marginHorizontal: space.sm,
                }}
              />
            );
          }
          if ('heading' in entry) {
            return (
              <Text
                key={`heading-${index}`}
                accessibilityRole="header"
                style={{
                  color: colors.ink3,
                  fontSize: textMin,
                  fontFamily: fonts.body,
                  paddingTop: space.sm,
                  paddingBottom: 2,
                  paddingHorizontal: space.md,
                }}
              >
                {entry.heading}
              </Text>
            );
          }
          if ('row' in entry) {
            return (
              <View key={`row-${index}`} style={{ flexDirection: 'row' }}>
                {entry.row.map((item) => renderItem(item, true))}
              </View>
            );
          }
          return renderItem(entry, false);
        })}
      </ScrollView>
    </Popover>
  );
}
