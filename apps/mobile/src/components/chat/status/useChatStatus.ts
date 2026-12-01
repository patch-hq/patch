// Everything the chat has to say about itself, gathered as data and sorted into tiers
// (spec/15 § Chat detail → Status). Each source is a small hook; the order is in ./types.

import type { ChatRow } from '../../../stores/types';
import { useAboutItems } from './useAboutItems';
import { useAwareItems } from './useAwareItems';
import { useRunningItems } from './useRunningItems';
import { tierItems, type ChatStatusModel } from './types';

export function useChatStatus(
  chatId: string,
  row: ChatRow | undefined,
  onReviewPending: () => void,
): ChatStatusModel {
  const items = [
    ...useAwareItems(row, onReviewPending),
    ...useRunningItems(chatId),
    ...useAboutItems(chatId, row),
  ];
  return tierItems(items);
}
