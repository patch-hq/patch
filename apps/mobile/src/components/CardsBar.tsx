// CardsBar — the glance cards Patch is holding (spec/16 § Glance cards), pinned
// under the timers. Tapping the cross dismisses a card everywhere.

import React, { type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { useCardsStore } from '../stores/cardsStore';
import { space, textMin, useTheme } from '../lib/theme';

export function CardsBar(): ReactElement | null {
  const colors = useTheme();
  const cards = useCardsStore((s) => s.cards);
  const dismiss = useCardsStore((s) => s.dismiss);
  if (cards.length === 0) return null;
  return (
    <View
      testID="cards-bar"
      style={{
        gap: space.sm,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        borderBottomWidth: 1,
        borderBottomColor: colors.lineSoft,
      }}
    >
      {cards.map((c) => (
        <View
          key={c.id}
          testID="card-row"
          style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
        >
          <Text style={{ color: colors.ink2, fontSize: textMin, flexShrink: 1 }}>
            {c.text}
            {c.detail !== undefined ? (
              <Text style={{ color: colors.ink3 }}>{`  ${c.detail}`}</Text>
            ) : null}
          </Text>
          <Pressable
            testID="card-dismiss"
            accessibilityLabel={`Dismiss ${c.text}`}
            hitSlop={8}
            onPress={() => void dismiss(c.id)}
          >
            <X size={16} color={colors.ink2} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
