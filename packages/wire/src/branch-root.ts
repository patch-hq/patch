// The name and shape of a chat's main track. Every chat has it from creation, so no reader guesses it.

import type { ChatBranch } from './events.js';

/** The id of a chat's main branch: the one every chat starts on and a fork's ancestry ends at. */
export function rootBranchId(chatId: string): string {
  return `${chatId}-b0`;
}

/** The branch graph of a chat that has never been forked. */
export function rootBranch(chatId: string, createdAt: number): ChatBranch {
  return {
    branchId: rootBranchId(chatId),
    parentBranchId: null,
    forkFromSeq: null,
    label: 'main',
    createdAt,
  };
}
