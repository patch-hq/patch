// A compact dropdown menu anchored at the top-right, for the chat-detail kebab
// (spec/15 § Chat detail). Deliberately NOT a centre-screen stacked-button
// Alert — that centred dialog was the "horrible pop-up". This is a small card
// that drops from under the header where the ⋯ lives, with a tap-outside
// backdrop to dismiss. Destructive items render in red. The composer's
// permission padlock reuses it with `placement="bottom"`, where a mode the
// chat's model cannot run is listed greyed (`disabled`) and the mode in force
// is ticked (`selected`).

import React from 'react';
import {
  BackHandler,
  Modal,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, type LucideIcon } from 'lucide-react-native';
import { registerOverlay } from '../lib/stallWatchdog';
import { fixed, fonts, radii, space, textMin, useTheme } from '../lib/theme';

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

/** A control's rectangle in window coordinates (`measureInWindow`): the card drops from under it. */
export interface MenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function AnchoredMenu({
  visible,
  items,
  onSelect,
  onDismiss,
  placement = 'top',
  anchorTo,
  nonModal = false,
}: {
  visible: boolean;
  items: AnchoredMenuEntry[];
  onSelect: (id: string) => void;
  onDismiss: () => void;
  /**
   * Where the card drops from: `top` under the header's ⋯ (the kebab), or
   * `bottom` over the composer's action row, for a control that lives there
   * (the permission padlock). Either way it is anchored to the right edge.
   */
  placement?: 'top' | 'bottom';
  /**
   * Drop from under this control instead of the screen's edge, right-aligned
   * with it (the call strip's output button, which sits mid-row). Overrides
   * `placement`; modal only.
   */
  anchorTo?: MenuAnchor;
  /**
   * Skip react-native's <Modal>. On Android, Modal always clears
   * FLAG_NOT_FOCUSABLE right after showing (it has to, to receive touches),
   * which hands window focus to the dialog and kills whatever IME was open on
   * the window underneath — there is no prop that stops it. The composer's
   * permission padlock needs the menu to open without dropping the keyboard
   * mid-type, so it renders a plain absolute overlay instead.
   *
   * Only correct with `placement="bottom"` from a component that itself sits
   * flush against the screen's bottom edge, the way the composer does — the
   * backdrop below is sized from that assumption, not measured.
   */
  nonModal?: boolean;
}): React.ReactElement | null {
  const insets = useSafeAreaInsets();
  const colors = useTheme();
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();

  React.useEffect(() => {
    if (!visible) return undefined;
    return registerOverlay(nonModal ? 'AnchoredMenu (non-modal)' : 'AnchoredMenu (modal)');
  }, [nonModal, visible]);

  React.useEffect(() => {
    if (!nonModal || !visible) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onDismiss();
      return true;
    });
    return () => sub.remove();
  }, [nonModal, visible, onDismiss]);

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
          onDismiss();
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

  const below = anchorTo !== undefined || placement === 'top';
  const anchor = anchorTo
    ? anchorTo.y + anchorTo.height + space.sm
    : placement === 'top'
      ? insets.top + 52
      : insets.bottom + space.xxxl + space.md;
  const right = anchorTo ? Math.max(space.md, windowWidth - anchorTo.x - anchorTo.width) : space.md;
  // The card stops short of the opposite edge of the window and scrolls, so a
  // long menu never runs off the screen.
  const maxHeight = windowHeight - anchor - (below ? insets.bottom : insets.top) - space.md;
  const card = (
    <View
      testID="anchored-menu-card"
      style={{
        position: 'absolute',
        ...(below ? { top: anchor } : { bottom: anchor }),
        maxHeight,
        right,
        minWidth: 180,
        maxWidth: windowWidth - right - space.md,
        backgroundColor: colors.paperRaised,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.divider,
        overflow: 'hidden',
        // Elevation/shadow so it reads as a floating menu.
        elevation: 8,
        shadowColor: fixed.shadow,
        shadowOpacity: 0.18,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 4 },
      }}
    >
      <ScrollView
        testID="anchored-menu-scroll"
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
    </View>
  );

  if (nonModal) {
    if (!visible) return null;
    return (
      <View
        pointerEvents="box-none"
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: windowHeight }}
      >
        {/* Backdrop sized to the window height and anchored to this
            component's own bottom edge — which, for the composer padlock,
            coincides with the screen's bottom edge (nothing renders below the
            composer), so it reaches the full visible area above without
            measuring it. Tap anywhere on it, outside the card, to dismiss. */}
        <Pressable style={{ flex: 1 }} onPress={onDismiss} accessibilityLabel="Dismiss menu">
          {card}
        </Pressable>
      </View>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDismiss}>
      {/* Full-screen backdrop — tap anywhere outside to dismiss. */}
      <Pressable style={{ flex: 1 }} onPress={onDismiss} accessibilityLabel="Dismiss menu">
        {card}
      </Pressable>
    </Modal>
  );
}
