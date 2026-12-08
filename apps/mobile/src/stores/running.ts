import type { RunningItem } from '@patch/wire';
import { useChatStore } from './chatStore';

export interface RunningState {
  items: RunningItem[];
  problems: Array<{ kind: 'process'; message: string }>;
}

export type AgentItem = Extract<RunningItem, { kind: 'agent' }>;

const NONE: RunningState = { items: [], problems: [] };

export const isEnded = (i: RunningItem): boolean => i.endedAt !== undefined;

export const useRunning = (chatId: string): RunningState =>
  useChatStore((s) => s.running[chatId] ?? NONE);

export const useAgent = (chatId: string, id: string): AgentItem | undefined =>
  useChatStore((s) =>
    s.running[chatId]?.items.find((i): i is AgentItem => i.kind === 'agent' && i.id === id),
  );

export function useAgentForCall(chatId: string, callId: string): AgentItem | undefined {
  return useChatStore((s) =>
    s.running[chatId]?.items.find((i): i is AgentItem => i.kind === 'agent' && i.callId === callId),
  );
}

export const isLiveStatus = (status: RunningItem['status']): boolean =>
  status === 'running' || status === 'awaiting-permission' || status === 'paused';
