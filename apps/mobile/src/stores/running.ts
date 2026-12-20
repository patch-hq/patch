import type { RunningItem } from '@patch/wire';
import { type RunningChat, useChatStore } from '@patch/client';

export type AgentItem = Extract<RunningItem, { kind: 'agent' }>;

const NONE: RunningChat = { items: [] };

export const useRunning = (chatId: string): RunningChat =>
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
