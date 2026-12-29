// A card waiting, folded (spec/14 § Decision cards): one line with a dot, the current card's title, how many are open
// and an up chevron. Tapping it opens the dock.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronUp } from 'lucide-react-native';
import type { DecisionView } from '@patch/wire';
import { useDeckStore } from '@patch/client';
import { fonts, radii, space, textMin, useTheme } from '../../../lib/theme';

export function DecisionFold({
  chatId,
  card,
  count,
}: {
  chatId: string;
  card: DecisionView;
  count: number;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID="decision-fold-line"
      accessibilityRole="button"
      accessibilityLabel={`Needs you: ${card.title}. ${count === 1 ? '1 card' : `${count} cards`} open.`}
      accessibilityHint="Opens the card"
      accessibilityState={{ expanded: false }}
      onPress={() => useDeckStore.getState().openCard(chatId, card.id)}
      style={{
        marginHorizontal: 10,
        marginBottom: space.sm,
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: space.lg,
        borderRadius: radii.lg + 2,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
      }}
    >
      <View
        style={{
          width: 8,
          height: 8,
          borderRadius: radii.xs,
          backgroundColor: colors.permission,
          marginRight: space.md,
        }}
      />
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          color: colors.ink,
          fontSize: 16,
          lineHeight: 24,
          fontFamily: fonts.bodyMedium,
        }}
      >
        {card.title}
      </Text>
      {count > 1 ? (
        <Text
          testID="decision-count"
          style={{ color: colors.ink3, fontSize: textMin, marginLeft: space.md }}
        >
          {count}
        </Text>
      ) : null}
      <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <ChevronUp size={20} color={colors.ink2} />
      </View>
    </Pressable>
  );
}
