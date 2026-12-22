import { describe, expect, it } from 'vitest';
import { ChatBranch, rootBranch, rootBranchId } from '../src/index.js';

describe("a chat's main branch", () => {
  it('is named after the chat and is a valid root of the branch graph', () => {
    expect(rootBranchId('chat_1')).toBe('chat_1-b0');
    const root = rootBranch('chat_1', 7);
    expect(ChatBranch.parse(root)).toEqual(root);
    expect(root).toMatchObject({ branchId: 'chat_1-b0', parentBranchId: null, forkFromSeq: null });
  });
});
