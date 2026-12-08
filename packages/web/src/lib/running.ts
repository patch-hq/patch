import type { RunningItem } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';

export type RunningAgent = Extract<RunningItem, { kind: 'agent' }>;
export type RunningWatch = Extract<RunningItem, { kind: 'watch' }>;

const NONE: readonly RunningItem[] = [];

export const KIND_WORD: Record<RunningItem['kind'], string> = {
  agent: 'Agent',
  watch: 'Task',
  process: 'Process',
};

const KIND_PLURAL: Record<RunningItem['kind'], [one: string, many: string]> = {
  agent: ['agent', 'agents'],
  watch: ['task', 'tasks'],
  process: ['process', 'processes'],
};

export const STATUS_LABEL: Record<RunningItem['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  paused: 'Paused',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function isLive(item: RunningItem): boolean {
  return item.endedAt === undefined;
}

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

/** A span in its largest whole unit: `40s`, `7m`, `2h`. */
export function shortSpan(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** "3 agents, 2 tasks": the live items counted by kind, in the order they first appear. */
export function countSummary(live: readonly RunningItem[]): string {
  const counts = new Map<RunningItem['kind'], number>();
  for (const i of live) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  return [...counts].map(([kind, n]) => `${n} ${KIND_PLURAL[kind][n === 1 ? 0 : 1]}`).join(', ');
}

/** The shell command that tails a watch's output file, run in the chat's own terminal. */
export function watchTailCommand(outputFile: string): string {
  return `tail -n 200 -f '${outputFile.replace(/'/g, `'\\''`)}'`;
}
