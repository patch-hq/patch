// The open card's head (spec/14 § Decision cards, spec/15 § Decision cards): the arrows and `2 of 5` when there is more
// than one, then ⋯ with Dismiss, and the chevron that folds.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListX,
  MoreHorizontal,
  X,
} from 'lucide-react-native';
import type { DecisionView } from '@patch/wire';
import { useDeckStore } from '@patch/client';
import { space, textMin, useTheme } from '../../../lib/theme';
import { AnchoredMenu } from '../../AnchoredMenu';
import { CardIcon } from '../../InboxCardHead';
import { usePopover } from '../../ui/Popover';
import { dismissAll, settleCard } from './settle';

export function DecisionHead({
  chatId,
  card,
  shown,
}: {
  chatId: string;
  card: DecisionView;
  shown: readonly DecisionView[];
}): React.ReactElement {
  const colors = useTheme();
  const menu = usePopover();
  const jump = usePopover();
  const at = shown.findIndex((c) => c.id === card.id);
  const step = (by: -1 | 1): void => useDeckStore.getState().step(chatId, shown, by);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44 }}>
      {shown.length > 1 ? (
        <>
          <CardIcon
            testID="decision-prev"
            label="Previous card"
            icon={ChevronLeft}
            disabled={at <= 0}
            onPress={() => step(-1)}
          />
          <Pressable
            ref={jump.ref}
            testID="decision-position"
            accessibilityRole="button"
            accessibilityLabel={`Card ${at + 1} of ${shown.length}, go to another`}
            onPress={jump.open}
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2 }}
          >
            <Text style={{ color: colors.ink3, fontSize: textMin, fontVariant: ['tabular-nums'] }}>
              {`${at + 1} of ${shown.length}`}
            </Text>
            <ChevronDown size={14} color={colors.ink3} />
          </Pressable>
          <AnchoredMenu
            of={jump}
            items={shown.map((c, i) => ({
              id: c.id,
              label: `${i + 1}. ${c.title}`,
              selected: i === at,
              testID: 'decision-jump-option',
            }))}
            onSelect={(id) => useDeckStore.getState().openCard(chatId, id)}
          />
          <CardIcon
            testID="decision-next"
            label="Next card"
            icon={ChevronRight}
            disabled={at === shown.length - 1}
            onPress={() => step(1)}
          />
        </>
      ) : null}
      <View style={{ flex: 1, minWidth: space.sm }} />
      <Pressable
        ref={menu.ref}
        testID="decision-more"
        accessibilityRole="button"
        accessibilityLabel="More"
        onPress={menu.open}
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <MoreHorizontal size={20} color={colors.ink2} />
      </Pressable>
      <AnchoredMenu
        of={menu}
        items={[
          {
            id: 'dismiss',
            label: 'Dismiss',
            detail: 'Agent receives no response',
            icon: X,
            destructive: true,
            testID: 'decision-dismiss',
          },
          ...(shown.length > 1
            ? [
                {
                  id: 'dismiss-all',
                  label: 'Dismiss all',
                  icon: ListX,
                  destructive: true,
                  testID: 'decision-dismiss-all',
                },
              ]
            : []),
        ]}
        onSelect={(id) =>
          id === 'dismiss-all'
            ? dismissAll(chatId, shown)
            : void settleCard(chatId, card.id, { action: 'dismiss' })
        }
      />
      <CardIcon
        testID="decision-fold"
        label="Fold"
        icon={ChevronDown}
        onPress={() => useDeckStore.getState().fold(chatId)}
      />
    </View>
  );
}
