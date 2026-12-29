// Settings → Chats → Cleanup → "Session history stored": what a surface says of the provider session data a host
// keeps, and the state of reading and clearing it. Web and phone draw it their own way from this.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatBytes,
  type SessionHistoryCleared,
  type SessionHistoryScope,
  type SessionHistorySizes,
} from '@patch/wire';

export const SESSION_HISTORY_SCOPES: ReadonlyArray<{ scope: SessionHistoryScope; label: string }> =
  [
    { scope: 'archived', label: 'Archived chats' },
    { scope: 'archived-and-errored', label: 'Archived and errored chats' },
    { scope: 'all-idle', label: "Every chat that isn't running" },
  ];

/** What clearing `scope` would reach. A chat that is running when it is asked is skipped, so this is the most it frees. */
export function scopeBytes(sizes: SessionHistorySizes, scope: SessionHistoryScope): number {
  if (scope === 'archived') return sizes.archived;
  if (scope === 'archived-and-errored') return sizes.archived + sizes.errored;
  return sizes.active + sizes.archived + sizes.errored;
}

/** "On this host: 16.2 GB. Active chats 11.2 GB, archived 4.7 GB, errored 0.3 GB." */
export function sessionHistorySub(sizes: SessionHistorySizes, hostName?: string): string {
  const total = sizes.active + sizes.archived + sizes.errored;
  const where = hostName === undefined ? 'On this host' : `On ${hostName}`;
  const unread =
    sizes.unreadable > 0
      ? ` ${sizes.unreadable} ${sizes.unreadable === 1 ? 'chat' : 'chats'} could not be read.`
      : '';
  return `${where}: ${formatBytes(total)}. Active chats ${formatBytes(sizes.active)}, archived ${formatBytes(sizes.archived)}, errored ${formatBytes(sizes.errored)}.${unread}`;
}

const chats = (n: number): string => `${n} ${n === 1 ? 'chat' : 'chats'}`;

/** "Freed 4.7 GB across 212 chats." and, when any were left, how many and why. */
export function sessionHistoryResultText(r: SessionHistoryCleared): {
  freed: string;
  skipped?: string;
} {
  const freed = `Freed ${formatBytes(r.bytesFreed)} across ${chats(r.chatsCleared)}.`;
  if (r.skipped.length === 0) return { freed };
  const inUse = r.skipped.filter((s) => s.reason === 'in_use').length;
  const failed = r.skipped.length - inUse;
  const parts = [
    ...(inUse > 0 ? [`${chats(inUse)} in use`] : []),
    ...(failed > 0 ? [`${chats(failed)} failed`] : []),
  ];
  return {
    freed,
    skipped: `${chats(r.skipped.length)} could not be cleared: ${parts.join(', ')}.`,
  };
}

export interface SessionHistoryState {
  sizes: SessionHistorySizes | undefined;
  /** Why the read failed, or null. */
  error: string | null;
  loading: boolean;
  reload(): void;
  /** Clears, then reads the sizes again. Rejects with the reason it failed. */
  clear(scope: SessionHistoryScope): Promise<SessionHistoryCleared>;
}

/** Reads a host's session data sizes once `enabled`, and clears by scope. The host is asked; nothing is assumed. */
export function useSessionHistory(
  read: () => Promise<SessionHistorySizes>,
  clearIt: (scope: SessionHistoryScope) => Promise<SessionHistoryCleared>,
  enabled = true,
): SessionHistoryState {
  const [sizes, setSizes] = useState<SessionHistorySizes | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const readRef = useRef(read);
  readRef.current = read;
  const load = useCallback(() => {
    setLoading(true);
    readRef.current().then(
      (s) => {
        setSizes(s);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      },
    );
  }, []);
  useEffect(() => {
    if (enabled) load();
  }, [enabled, load]);
  const clear = useCallback(
    async (scope: SessionHistoryScope) => {
      const done = await clearIt(scope);
      load();
      return done;
    },
    [clearIt, load],
  );
  return { sizes, error, loading, reload: load, clear };
}
