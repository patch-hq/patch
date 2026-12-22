// A to-do card's items (spec/15 § Decision cards): each is ticked on its own and the agent hears it at once.

import React from 'react';
import { Pressable, View } from 'react-native';
import { Check } from 'lucide-react-native';
import type { DecisionView } from '@patch/wire';
import { radii, space, useTheme } from '../../lib/theme';
import { ActionText } from './timeline/AskHumanCard';

export function TodoItems({
  items,
  ticking,
  onTick,
}: {
  items: NonNullable<DecisionView['items']>;
  /** Items ticked here that the host has not yet confirmed. */
  ticking: ReadonlySet<string>;
  onTick(itemId: string): void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View testID="decision-items" style={{ gap: space.xs }}>
      {items.map((item) => {
        const done = item.done || ticking.has(item.id);
        return (
          <Pressable
            key={item.id}
            testID="decision-item"
            accessibilityRole="checkbox"
            accessibilityLabel={item.text}
            accessibilityState={{ checked: done }}
            disabled={done}
            onPress={() => onTick(item.id)}
            style={{
              minHeight: 44,
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.md,
            }}
          >
            <View
              style={{
                width: 22,
                height: 22,
                borderRadius: radii.sm,
                borderWidth: 1.5,
                borderColor: done ? colors.leaf : colors.ink3,
                backgroundColor: done ? colors.leaf : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {done ? <Check size={15} color={colors.onAccent} /> : null}
            </View>
            <View style={{ flex: 1, opacity: done ? 0.55 : 1 }}>
              <ActionText text={item.text} />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}
