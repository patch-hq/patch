import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { radii, space, useTheme } from '../../lib/theme';

/** The leading `> ` blocks of the draft, as cards above the input (spec/15 § Composer — quotes). */
export function QuoteCards({
  quotes,
  onRemove,
}: {
  quotes: string[];
  onRemove(index: number): void;
}): React.ReactElement | null {
  const colors = useTheme();
  if (quotes.length === 0) return null;
  return (
    <View testID="composer-quotes" style={{ gap: space.xs, paddingBottom: space.xs }}>
      {quotes.map((q, i) => (
        <View
          key={i}
          testID="composer-quote"
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: space.xs,
            paddingVertical: space.xs,
            paddingLeft: space.sm,
            paddingRight: space.xs,
            borderRadius: radii.sm,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Text style={{ flex: 1, color: colors.ink2 }} numberOfLines={3}>
            {q}
          </Text>
          <Pressable
            testID="composer-quote-remove"
            accessibilityLabel="remove quote"
            hitSlop={8}
            onPress={() => onRemove(i)}
          >
            <X size={16} color={colors.ink2} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
