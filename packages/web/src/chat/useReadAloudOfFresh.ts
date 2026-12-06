import { useEffect, useRef } from 'react';
import type { ChatEventEntry } from '../stores/chatStore.js';
import { useReadAloud } from '../lib/readAloud.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { errorCopy } from '@patch/wire';

const FRESH_REPLY_MS = 60_000;

/**
 * Speaks an assistant reply that lands while this chat is mounted, when
 * read-aloud is on. Runs in every mounted pane. Replies already in the
 * transcript at open are the baseline and are never spoken; a live call speaks
 * for itself (spec/07).
 */
export function useReadAloudOfFresh(chatId: string, timeline: readonly ChatEventEntry[]): void {
  const readAll = useReadAloud((s) => s.readAll);
  const pushError = useUiStore((s) => s.pushError);
  const callLive = useVoiceStore(
    (s) =>
      s.call?.chatId === chatId || Object.values(s.remoteCalls).some((c) => c.chatId === chatId),
  );
  const baseline = useRef<{ chatId: string; seq: number } | null>(null);
  useEffect(() => {
    const prev = baseline.current?.chatId === chatId ? baseline.current.seq : null;
    let latest = -1;
    let fresh: ChatEventEntry | undefined;
    for (const e of timeline) {
      if (e.kind !== 'message' || e.role !== 'assistant' || e.streaming) continue;
      if (e.seq > latest) latest = e.seq;
      if (
        prev !== null &&
        e.seq > prev &&
        e.messageAt !== undefined &&
        Date.now() - e.messageAt < FRESH_REPLY_MS
      ) {
        fresh = e;
      }
    }
    if (timeline.length > 0) baseline.current = { chatId, seq: Math.max(prev ?? -1, latest) };
    if (!readAll || !fresh || callLive) return;
    try {
      useReadAloud.getState().speak(`${chatId}:${fresh.seq}`, fresh.content ?? '');
    } catch (err) {
      console.error('Read aloud failed', err);
      pushError(errorCopy.failed('read aloud'), {
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }, [timeline, readAll, callLive, chatId, pushError]);
}
