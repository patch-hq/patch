// The card the Chats tab draws a group of rows in (spec/15 ## Chats tab): a raised
// panel with rounded outer corners and a hairline between rows. The list is flat,
// so each row draws its own slice of the card from its place in it (`CardPos`).

import React from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import type { CardPos } from '../../lib/chatList';
import { radii, space, useTheme, type ThemeColors } from '../../lib/theme';

/** Where a row's hairline starts: clear of the badge or glyph at the row's left. */
export const CARD_RULE_INSET = 46;

export function cardSlice(pos: CardPos, background: string): ViewStyle {
  const top = pos === 'only' || pos === 'first' ? radii.lg : 0;
  const bottom = pos === 'only' || pos === 'last' ? radii.lg : 0;
  return {
    backgroundColor: background,
    borderTopLeftRadius: top,
    borderTopRightRadius: top,
    borderBottomLeftRadius: bottom,
    borderBottomRightRadius: bottom,
  };
}

/** The gap under a card's last row. */
export function cardGap(pos: CardPos): number {
  return pos === 'only' || pos === 'last' ? space.xs : 0;
}

/** The hairline over every row but a card's first. */
export function CardRule({
  pos,
  colors,
}: {
  pos: CardPos;
  colors: ThemeColors;
}): React.ReactElement | null {
  return pos === 'only' || pos === 'first' ? null : (
    <View
      style={{
        position: 'absolute',
        top: 0,
        left: CARD_RULE_INSET,
        right: 0,
        height: StyleSheet.hairlineWidth,
        backgroundColor: colors.lineSoft,
      }}
    />
  );
}

/** A plain pressable row of a card, for the rows that are not chats. */
export function CardRow({
  pos,
  onPress,
  testID,
  children,
}: {
  pos: CardPos;
  onPress: () => void;
  testID: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ marginHorizontal: space.md, marginBottom: cardGap(pos) }}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        onPress={onPress}
        style={{
          ...cardSlice(pos, colors.paperRaised),
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          paddingHorizontal: space.md,
          paddingVertical: space.md,
        }}
      >
        <CardRule pos={pos} colors={colors} />
        {children}
      </Pressable>
    </View>
  );
}
