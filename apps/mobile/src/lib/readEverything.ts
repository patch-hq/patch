// Read everything: speak each assistant reply that settles while a chat is open.
// A reply counts as new only if it is past the seq seen on arrival AND the host
// stamped it within the last minute, so a replay never reads history.

import React from 'react';
import type { ChatEventEntry } from '../stores/chatStore';
import { useVoiceStore } from '../stores/voiceStore';
import { useReadAloud } from './readAloud';

const FRESH_MS = 60_000;

/** The newest settled assistant reply past `baseline`, stamped within a minute of `now`. */
export function freshReply(
  timeline: readonly ChatEventEntry[],
  baseline: number,
  now: number,
): ChatEventEntry | undefined {
  let fresh: ChatEventEntry | undefined;
  for (const e of timeline) {
    if (e.kind !== 'message' || e.role !== 'assistant') continue;
    if (
      e.seq > baseline &&
      e.messageAt !== undefined &&
      now - e.messageAt < FRESH_MS &&
      (fresh === undefined || e.seq > fresh.seq)
    ) {
      fresh = e;
    }
  }
  return fresh;
}

export function latestAssistantSeq(timeline: readonly ChatEventEntry[]): number {
  let latest = -1;
  for (const e of timeline) {
    if (e.kind === 'message' && e.role === 'assistant' && e.seq > latest) {
      latest = e.seq;
    }
  }
  return latest;
}

export function useReadEverything(chatId: string, timeline: readonly ChatEventEntry[]): void {
  const readAll = useReadAloud((s) => s.readAll);
  // A live call reads the replies itself; a second reader would talk over it and hold the audio focus.
  const callLive = useVoiceStore((s) => s.activeSession !== null);
  const baseline = React.useRef<number | null>(null);
  React.useEffect(() => {
    baseline.current = null;
  }, [chatId]);
  React.useEffect(() => {
    const prev = baseline.current;
    const fresh = prev === null ? undefined : freshReply(timeline, prev, Date.now());
    if (timeline.length > 0) {
      baseline.current = Math.max(prev ?? -1, latestAssistantSeq(timeline));
    }
    if (readAll && !callLive && fresh !== undefined) {
      // A background read never shows an error (spec/14 § Read everything aloud).
      try {
        useReadAloud
          .getState()
          .speak(`${chatId}:${fresh.seq}`, fresh.content ?? '', { quiet: true });
      } catch (e) {
        console.error(`[read-aloud] background read skipped: ${(e as Error).message}`);
      }
    }
  }, [timeline, readAll, callLive, chatId]);
}
