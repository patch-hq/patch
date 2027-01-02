// spec/15 § Chat detail — Delegate tool row: a `patch_delegate` call carries
// a live status pill and a row that opens the agent's own chat, rather than
// collapsing like an ordinary tool call.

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
  textOf,
} from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams, routerMock, __resetRouterMock } from './stubs/expo-router';
import { openSheet } from './testUtils/status';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
    uploadAttachment: vi.fn(),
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
  __resetRouterMock();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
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
  it('shows a fixed Started pill once the ack lands', () => {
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

  it('is a collapsible row that opens the agent’s own chat, not a copy of it', async () => {
    emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('agent-open'))).toHaveLength(0);
    await actAsync(async () => {
      findHost(r.root, byTestId('delegate-tool-call-summary')).props.onPress();
      await flush();
    });
    expect(routerMock.push).not.toHaveBeenCalled();
    findHost(r.root, byTestId('agent-open')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/sub-1');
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

describe('the agent row above the composer', () => {
  const blocks = (r: ReturnType<typeof renderRN>) =>
    findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('agent-block-'));
  const done = { status: 'done', endedAt: 1, canStop: false };

  it('is absent with no agents, and says nothing of them on the strip', () => {
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('agent-row'))).toHaveLength(0);
    setAgents(['sub-1', 'draft the email']);
    expect(findAllHost(r.root, byTestId('agent-row'))).toHaveLength(1);
    expect(textOf(findHost(r.root, byTestId('status-strip')))).toBe('Goal');
  });

  it('is a block per agent: the one waiting on the person first, a paused one by its label', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(
      ['sub-1', 'draft the email'],
      ['sub-2', 'build the design', { status: 'awaiting-permission' }],
      ['sub-3', 'review it', { status: 'paused' }],
    );
    expect(blocks(r).map((b) => b.props.accessibilityLabel)).toEqual([
      'build the design, waiting',
      'draft the email, working',
      'review it, paused',
    ]);
  });

  it('opens the agent’s own chat on a tap', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(['sub-1', 'draft the email']);
    actSync(() => findHost(r.root, byTestId('agent-block-sub-1')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/chats/sub-1');
  });

  it('drops an agent once it is done', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(['sub-1', 'draft the email'], ['sub-2', 'build the design']);
    setAgents(['sub-1', 'draft the email', done], ['sub-2', 'build the design']);
    expect(blocks(r)).toHaveLength(1);
    setAgents(['sub-1', 'draft the email', done], ['sub-2', 'build the design', done]);
    expect(findAllHost(r.root, byTestId('agent-row'))).toHaveLength(0);
  });

  it('is a list that mounts only a window of a thousand agents', () => {
    const r = renderRN(<ChatDetailScreen />);
    setAgents(
      ...Array.from({ length: 1000 }, (_, i): [string, string] => [`s${i}`, `worker ${i}`]),
    );
    expect(findHost(r.root, byTestId('agent-row')).type).toBe('FlatList');
  });

  it('are not in the status sheet or the background count', () => {
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.running',
        chatId: 'c1',
        items: [
          {
            kind: 'agent',
            id: 'sub-1',
            label: 'draft the email',
            status: 'running',
            startedAt: 1,
            canStop: true,
          },
          {
            kind: 'process',
            id: '1:1',
            pid: 1,
            label: 'sleep',
            command: 'sleep 99',
            status: 'running',
            startedAt: 1,
            canStop: true,
          },
        ],
      } as never);
    });
    openSheet(r);
    expect(textOf(findHost(r.root, byTestId('status-chip-background')))).toBe('1');
    expect(findAllHost(r.root, byTestId('status-delegate'))).toHaveLength(0);
  });
});
