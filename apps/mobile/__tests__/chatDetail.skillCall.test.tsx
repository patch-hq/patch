// app/chats/[chatId].tsx — a `Skill` tool call's row opens that skill's
// SKILL.md in the file editor (mirrors web's SkillToolCall, spec/15 § Chat
// detail). A skill the host cannot point at states why instead of linking.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  findAllHost,
  findHost,
  byTestId,
  actAsync,
  actSync,
  flush,
} from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams } from './stubs/expo-router';
import { openFiles, resetTabs } from './testUtils/tabs';

const skillsMock = vi.fn();
vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    skills: (...a: unknown[]) => skillsMock(...a),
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

function skillCall(name: string): void {
  useChatStore.getState().applyEvent({
    type: 'chat.tool_call',
    chatId: 'c1',
    seq: 1,
    tool: 'Skill',
    args: { skill: name },
    callId: 's1',
  } as never);
}

beforeEach(resetTabs);
beforeEach(async () => {
  vi.clearAllMocks();
  skillsMock.mockReset();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'h1',
      name: 'My Chat',
      folder: '/home/tom/project',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ] as never);
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('Skill tool call row', () => {
  it('tapping it opens the skill file in the editor', async () => {
    skillsMock.mockResolvedValue({
      skills: ['buy'],
      paths: { buy: '/home/tom/project/.claude/skills/buy/SKILL.md' },
    });
    skillCall('buy');
    const r = renderRN(<ChatDetailScreen />);
    await actAsync(flush);
    actSync(() => findHost(r.root, byTestId('tool-call-summary')).props.onPress());
    expect(skillsMock).toHaveBeenCalledWith('/home/tom/project', 'h1');
    const link = findAllHost(r.root, byTestId('tool-call-skill-link'));
    expect(link).toHaveLength(1);
    actSync(() => link[0]!.props.onPress());
    expect(openFiles({ kind: 'chat', chatId: 'c1' })).toEqual([
      {
        kind: 'file',
        hostId: 'h1',
        path: '/home/tom/project/.claude/skills/buy/SKILL.md',
      },
    ]);
  });

  it('a skill the host does not have says so and is not tappable', async () => {
    skillsMock.mockResolvedValue({ skills: [], paths: {} });
    skillCall('ghost');
    const r = renderRN(<ChatDetailScreen />);
    await actAsync(flush);
    actSync(() => findHost(r.root, byTestId('tool-call-summary')).props.onPress());
    expect(findAllHost(r.root, byTestId('tool-call-skill-link'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('tool-call-skill-unavailable'))).toHaveLength(1);
  });

  it('a failed lookup is shown, not hidden', async () => {
    skillsMock.mockRejectedValue(new Error('boom'));
    skillCall('buy');
    const r = renderRN(<ChatDetailScreen />);
    await actAsync(flush);
    actSync(() => findHost(r.root, byTestId('tool-call-summary')).props.onPress());
    const note = findAllHost(r.root, byTestId('tool-call-skill-unavailable'));
    expect(note).toHaveLength(1);
    expect(JSON.stringify(note[0]!.props.children)).toContain('boom');
  });
});
