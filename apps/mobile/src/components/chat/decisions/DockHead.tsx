// The open card's head (spec/14 § Decision cards, § Requests; spec/15 § Decision cards): `2 of 5`, which opens the
// list, with arrows beside it on a decision; what the card is; what it offers; and the chevron that folds.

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
import { useDeckStore, type DockItem } from '@patch/client';
import { space, textMin, useTheme } from '../../../lib/theme';
import { AnchoredMenu } from '../../AnchoredMenu';
import { CardIcon } from '../../InboxCardHead';
import { usePopover } from '../../ui/Popover';
import { dismissAll, settleCard } from './settle';

export const titleOf = (i: DockItem): string =>
  i.kind === 'request' ? i.request.title : i.card.title;

function Position({
  deckKey,
  items,
  at,
  chevron,
}: {
  deckKey: string;
  items: readonly DockItem[];
  at: number;
  chevron: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const jump = usePopover();
  return (
    <>
      <Pressable
        ref={jump.ref}
        testID="decision-position"
        accessibilityRole="button"
        accessibilityLabel={`${at + 1} of ${items.length}, go to another`}
        onPress={jump.open}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2 }}
      >
        <Text style={{ color: colors.ink3, fontSize: textMin, fontVariant: ['tabular-nums'] }}>
          {`${at + 1} of ${items.length}`}
        </Text>
        {chevron ? <ChevronDown size={14} color={colors.ink3} /> : null}
      </Pressable>
      <AnchoredMenu
        of={jump}
        items={items.map((c, i) => ({
          id: c.id,
          label: `${i + 1}. ${titleOf(c)}`,
          selected: i === at,
          testID: 'decision-jump-option',
        }))}
        onSelect={(id) => useDeckStore.getState().openCard(deckKey, id)}
      />
    </>
  );
}

export function DockHead({
  deckKey,
  items,
  currentId,
  steps = false,
  lead,
  actions,
}: {
  /** The deck the dock keeps its place in: the chat, or a side thread of it. */
  deckKey: string;
  items: readonly DockItem[];
  currentId: string;
  /** Arrows beside the position, for cards that are stepped through. */
  steps?: boolean;
  /** What the card is, after the position. */
  lead?: string;
  /** Before the fold. */
  actions: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const at = items.findIndex((c) => c.id === currentId);
  const step = (by: -1 | 1): void => useDeckStore.getState().step(deckKey, items, by);
  const many = items.length > 1;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 44,
        paddingLeft: steps ? 0 : space.lg,
      }}
    >
      {many && steps ? (
        <CardIcon
          testID="decision-prev"
          label="Previous card"
          icon={ChevronLeft}
          disabled={at <= 0}
          onPress={() => step(-1)}
        />
      ) : null}
      {many ? <Position deckKey={deckKey} items={items} at={at} chevron={steps} /> : null}
      {steps && many ? (
        <CardIcon
          testID="decision-next"
          label="Next card"
          icon={ChevronRight}
          disabled={at === items.length - 1}
          onPress={() => step(1)}
        />
      ) : null}
      {lead === undefined ? null : (
        <Text
          testID="request-lead"
          style={{ color: colors.ink3, fontSize: textMin, marginLeft: many ? space.xs : 0 }}
        >
          {many ? `· ${lead}` : lead}
        </Text>
      )}
      <View style={{ flex: 1, minWidth: space.sm }} />
      {actions}
      <CardIcon
        testID="decision-fold"
        label="Fold"
        icon={ChevronDown}
        onPress={() => useDeckStore.getState().fold(deckKey)}
      />
    </View>
  );
}

/** A decision's ⋯: Dismiss this card, or all of them. */
export function DecisionMore({
  chatId,
  card,
  cards,
}: {
  chatId: string;
  card: DecisionView;
  cards: readonly DecisionView[];
}): React.ReactElement {
  const colors = useTheme();
  const menu = usePopover();
  return (
    <>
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
          ...(cards.length > 1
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
            ? dismissAll(chatId, cards)
            : void settleCard(chatId, card.id, { action: 'dismiss' })
        }
      />
    </>
  );
}
