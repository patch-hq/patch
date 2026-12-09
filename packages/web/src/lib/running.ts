import { isLive, type RunningItem } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';

export type RunningAgent = Extract<RunningItem, { kind: 'agent' }>;
export type RunningWatch = Extract<RunningItem, { kind: 'watch' }>;

const NONE: readonly RunningItem[] = [];

export function useRunningItems(chatId: string): readonly RunningItem[] {
  return useChatStore((s) => s.running[chatId]?.items ?? NONE);
}

export function useRunningAgent(
  chatId: string,
  match: (a: RunningAgent) => boolean,
): RunningAgent | undefined {
  return useChatStore((s) =>
    s.running[chatId]?.items.find((i): i is RunningAgent => i.kind === 'agent' && match(i)),
  );
}

/** True when the chat has live items, for readers that only need to know whether work is going on. */
export function hasLiveRunning(
  running: Record<string, { items: readonly RunningItem[] }>,
  chatId: string,
): boolean {
  return running[chatId]?.items.some(isLive) ?? false;
}
