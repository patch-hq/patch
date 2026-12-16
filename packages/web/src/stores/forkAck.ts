import { entriesOf, isLogged, rowsStateOf } from '@patch/wire/rows';
import { useChatStore } from './chatStore.js';

const FORK_ACK_TIMEOUT_MS = 15_000;

/**
 * After a fork request goes out: calls `onBranch` with the new active branch once the
 * host announces it, then drops the old track's entries (the turn forked at and
 * everything below it) from the timeline. The prefix above is shared with the
 * new track, so it stays and the fork's turn streams in beneath it. A refused
 * or unconfirmed fork leaves the turns alone and rejects.
 */
export function awaitForkAck(
  chatId: string,
  fromSeq: number,
  onBranch: (branchId: string | null) => void,
): Promise<void> {
  const before = useChatStore.getState().branchGraphs[chatId]?.activeBranchId;
  // Captured now: the socket coalesces events, so the new track's echo can land
  // in the same commit as the acknowledgement and must not be filtered out by seq.
  const leaving = new Set(
    entriesOf(rowsStateOf(useChatStore.getState().timelines[chatId] ?? []))
      .filter((e) => isLogged(e) && e.seq >= fromSeq)
      .map((e) => e.key),
  );
  return new Promise((resolve, reject) => {
    const unsubscribe = useChatStore.subscribe((s) => {
      const now = s.branchGraphs[chatId]?.activeBranchId;
      if (now === before) return;
      unsubscribe();
      clearTimeout(timer);
      // Before the store changes: effects reacting to the new branch must already know the edit made it.
      onBranch(now ?? null);
      useChatStore.setState((st) => ({
        timelines: {
          ...st.timelines,
          [chatId]: entriesOf(rowsStateOf(st.timelines[chatId] ?? [])).filter(
            (e) => !leaving.has(e.key),
          ),
        },
      }));
      resolve();
    });
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('the host did not confirm the new track'));
    }, FORK_ACK_TIMEOUT_MS);
  });
}
