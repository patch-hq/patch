// The Chats-tab row says what the chat is still waiting for, and nothing when it waits for nothing.
import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderRN, queryHost, findHost, byTestId, textOf } from './testUtils/render';
import { PendingLine } from '../src/components/chats/PendingLine';
import type { ChatRow } from '@patch/client';

const idle = {
  chatId: 'c1',
  pendingWake: null,
  goalSet: null,
  backgroundTasks: 0,
  runningAgents: 0,
} as unknown as ChatRow;

describe('PendingLine', () => {
  it('draws nothing when nothing is pending', () => {
    const r = renderRN(<PendingLine row={idle} />);
    expect(queryHost(r.root, byTestId('row-pending-c1'))).toBeNull();
  });

  it('lists the wake, watches and sub-agents', () => {
    const row = {
      ...idle,
      pendingWake: { message: 'm', fireAt: Date.now() + 60_000, every: 600_000 },
      backgroundTasks: 3,
      runningAgents: 1,
    } as unknown as ChatRow;
    const r = renderRN(<PendingLine row={row} />);
    const text = textOf(findHost(r.root, byTestId('row-pending-c1')));
    expect(text).toContain('Wake every 10m');
    expect(text).toContain('2 watches');
    expect(text).toContain('1 agent');
  });
});
