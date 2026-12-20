// spec/15 § Chat detail — Delegate tool row: a `patch_delegate` call carries
// a live status pill and an "Open transcript" row that pushes a read-only
// screen, rather than collapsing like an ordinary tool call.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  actSync,
  actAsync,
  flush,
  findHost,
  findAllHost,
  byTestId,
  hasText,
} from './testUtils/render';
import { useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __setLocalSearchParams, routerMock, __resetRouterMock } from './stubs/expo-router';
import { openSheet } from './testUtils/status';

const getDelegateHistory = vi.fn(async () => ({
  events: [
    { seq: 0, role: 'user', content: 'go do the thing' },
    { seq: 1, role: 'assistant', content: 'done, here is the result' },
  ],
}));

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
    uploadAttachment: vi.fn(),
    getDelegateHistory: (...args: unknown[]) =>
      (getDelegateHistory as unknown as (...a: unknown[]) => Promise<unknown>)(...args),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  vi.clearAllMocks();
  getDelegateHistory.mockClear();
  __resetRouterMock();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'My Chat',
      folder: '~/project',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

type AgentFields = Record<string, unknown>;

function setAgents(...agents: Array<[id: string, label: string, over?: AgentFields]>): void {
  actSync(() => {
    useChatStore.getState().applyEvent({
      type: 'chat.running',
      chatId: 'c1',
      items: agents.map(([id, label, over]) => ({
        kind: 'agent',
        id,
        label,
        status: 'running',
        startedAt: Date.now(),
        canStop: true,
        ...over,
      })),
    } as never);
  });
}

function emitDelegateCall(tool: string, result: unknown): void {
  useChatStore.getState().applyEvent({
    type: 'chat.tool_call',
    chatId: 'c1',
    seq: 1,
    tool,
    args: { prompt: 'go do the thing' },
    callId: 'call-1',
  });
  useChatStore.getState().applyEvent({
    type: 'chat.tool_result',
    chatId: 'c1',
    seq: 2,
    callId: 'call-1',
    result,
  } as never);
}

describe('patch_delegate tool row', () => {
  it('shows a fixed Started pill and Open transcript row once the ack lands', () => {
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('tool-source')), 'Agents · Started')).toBe(true);
    expect(findHost(r.root, byTestId('delegate-tool-call-summary'))).toBeDefined();
  });

  it('falls back to the ordinary collapsed row before the ack has landed', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'patch_delegate',
      args: { prompt: 'go do the thing' },
      callId: 'call-1',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('delegate-tool-call'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('delegate-tool-call'))).toHaveLength(0);
  });

  it('a waiting patch_agent call with no result yet shows its running child from the list by its call id', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_agent',
      args: { prompt: 'go do the thing', title: 'draft the email' },
      callId: 'call-1',
    });
    setAgents(['sub-1', 'draft the email', { callId: 'call-1' }]);
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('tool-source')), 'Agents · Running')).toBe(true);
    expect(findHost(r.root, byTestId('delegate-tool-call-summary'))).toBeDefined();
  });

  it('does not re-colour the spawn pill when the child later runs again or settles', () => {
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    const r = renderRN(<ChatDetailScreen />);
    for (const status of ['done', 'running', 'failed']) {
      setAgents(['sub-1', 'draft the email', { status }]);
      expect(hasText(findHost(r.root, byTestId('tool-source')), 'Agents · Started')).toBe(true);
    }
  });

  it('an update for a DIFFERENT subagent id leaves this row alone', () => {
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    const r = renderRN(<ChatDetailScreen />);
    setAgents(['sub-2', 'something else', { status: 'done', endedAt: 1, canStop: false }]);
    expect(hasText(findHost(r.root, byTestId('tool-source')), 'Agents · Started')).toBe(true);
  });

  it('is a collapsible row: collapsed by default, expands inline to the transcript, collapses again', async () => {
    emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('delegate-transcript-stream'))).toHaveLength(0);
    expect(getDelegateHistory).not.toHaveBeenCalled();

    await actAsync(async () => {
      findHost(r.root, byTestId('delegate-tool-call-summary')).props.onPress();
      await flush();
    });
    expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1');
    expect(findAllHost(r.root, byTestId('delegate-transcript-msg'))).toHaveLength(2);
    expect(hasText(r.root, 'done, here is the result')).toBe(true);
    // Inline in the parent: no navigation to a screen of its own.
    expect(routerMock.push).not.toHaveBeenCalled();

    await actAsync(async () => {
      findHost(r.root, byTestId('delegate-tool-call-summary')).props.onPress();
      await flush();
    });
    expect(findAllHost(r.root, byTestId('delegate-transcript-stream'))).toHaveLength(0);
  });

  it('a failed transcript fetch shows the error and logs it, instead of spinning forever', async () => {
    emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getDelegateHistory.mockRejectedValueOnce(new Error('chat_not_found'));
    const r = renderRN(<ChatDetailScreen />);
    await actAsync(async () => {
      findHost(r.root, byTestId('delegate-tool-call-summary')).props.onPress();
      await flush();
    });
    expect(findAllHost(r.root, byTestId('delegate-transcript-error'))).toHaveLength(1);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('reads the ack out of an MCP text block, not just a direct object', () => {
    emitDelegateCall('patch_delegate', {
      content: [{ type: 'text', text: JSON.stringify({ id: 'sub-1', label: 'draft the email' }) }],
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findHost(r.root, byTestId('tool-source'))).toBeDefined();
  });

  it('leaves patch_delegate_list / patch_delegate_stop on the ordinary collapsed row', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_delegate_list',
      args: {},
      callId: 'call-1',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('delegate-tool-call'))).toHaveLength(0);
  });
});

describe('running delegates in the status sheet', () => {
  const rows = (r: ReturnType<typeof renderRN>) => findAllHost(r.root, byTestId('status-delegate'));
  const done = { status: 'done', endedAt: 1, canStop: false };

  it('counts live workers on the agents chip and lists each in the sheet', () => {
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('status-chip-agent'))).toHaveLength(0);
    setAgents(['sub-1', 'draft the email'], ['sub-2', 'build the design']);
    expect(hasText(findHost(r.root, byTestId('status-chip-agent')), '2 agents')).toBe(true);
    openSheet(r);
    expect(rows(r)).toHaveLength(2);
    expect(hasText(rows(r)[0]!, 'draft the email')).toBe(true);
    expect(hasText(rows(r)[0]!, 'agent')).toBe(true);
  });

  it('a hundred agents are one chip, and the sheet shows them a page at a time', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(...Array.from({ length: 100 }, (_, i): [string, string] => [`s${i}`, `worker ${i}`]));
    expect(hasText(findHost(r.root, byTestId('status-chip-agent')), '100 agents')).toBe(true);
    openSheet(r);
    expect(rows(r)).toHaveLength(25);
    actSync(() => findHost(r.root, byTestId('status-show-more')).props.onPress());
    expect(rows(r)).toHaveLength(50);
  });

  it('shows how long ago a running subagent last did anything', () => {
    const r = renderRN(<ChatDetailScreen />);
    const now = Date.now();
    setAgents([
      'sub-1',
      'draft the email',
      { startedAt: now - 300_000, lastActivityAt: now - 125_000 },
    ]);
    openSheet(r);
    expect(hasText(rows(r)[0]!, 'active 2m')).toBe(true);
  });

  it('drops them from the line and the sheet when done', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(['sub-1', 'draft the email'], ['sub-2', 'build the design']);
    openSheet(r);
    setAgents(['sub-1', 'draft the email', done], ['sub-2', 'build the design']);
    expect(rows(r)).toHaveLength(1);
    setAgents(['sub-1', 'draft the email', done], ['sub-2', 'build the design', done]);
    expect(findAllHost(r.root, byTestId('status-strip'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('status-sheet'))).toHaveLength(0);
  });

  it('shows "out of credit until <time>" for a parked subagent and running time again once it resumes', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents([
      'sub-1',
      'draft the email',
      { outOfCredit: { resetsAt: new Date(2030, 0, 15, 14, 5).getTime() } },
    ]);
    openSheet(r);
    expect(hasText(rows(r)[0]!, 'out of credit until')).toBe(true);
    setAgents(['sub-1', 'draft the email']);
    expect(hasText(rows(r)[0]!, 'out of credit')).toBe(false);
  });

  it('opens the read-only transcript from the row', async () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(['sub-1', 'draft the email']);
    openSheet(r);
    await actAsync(async () => {
      findHost(r.root, byTestId('status-delegate-open')).props.onPress();
      await flush();
    });
    expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1');
  });
});

describe('transcript refresh', () => {
  it('reads on open, then again only when the agent’s list item changes — no interval', async () => {
    emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
    setAgents(['sub-1', 'draft the email', { lastActivityAt: 1 }]);
    const r = renderRN(<ChatDetailScreen />);
    await actAsync(async () => {
      findHost(r.root, byTestId('delegate-tool-call-summary')).props.onPress();
      await flush();
    });
    expect(getDelegateHistory).toHaveBeenCalledTimes(1);
    await actAsync(async () => {
      await flush();
    });
    expect(getDelegateHistory).toHaveBeenCalledTimes(1);
    await actAsync(async () => {
      setAgents(['sub-1', 'draft the email', { lastActivityAt: 2 }]);
      await flush();
    });
    expect(getDelegateHistory).toHaveBeenCalledTimes(2);
  });
});
