// What the phone does with a chat-search hit: the words under it, and where a tap goes.

import { hitMeta, searchHitSeq } from '@patch/client';
import type { ChatSearchHit } from '@patch/wire';

export function hitMetaLine(hit: ChatSearchHit): string {
  const { folder, group, matches } = hitMeta(hit);
  return [folder, group, matches].filter((p): p is string => p !== null && p !== '').join(' · ');
}

export function searchHitRoute(hit: Pick<ChatSearchHit, 'chatId' | 'snippet'>): {
  pathname: '/chats/[chatId]';
  params: { chatId: string; seq?: string };
} {
  const seq = searchHitSeq(hit);
  return {
    pathname: '/chats/[chatId]',
    params: seq === undefined ? { chatId: hit.chatId } : { chatId: hit.chatId, seq: String(seq) },
  };
}
