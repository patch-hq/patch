// A skill named in a sent message is drawn as a chip with its readable name,
// and tapping it opens the skill's SKILL.md in the host file editor
// (spec/15 § Skill chips in sent messages).

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, byTestId, actAsync, actSync, flush } from './testUtils/render';
import { __lastRenderer } from './stubs/markdown-display';
import { SkillChip, SkillChipChatContext } from '../src/components/SkillChip';
import { resetSkillFilesCache } from '../src/lib/useSkillFiles';
import { useUiStore } from '../src/stores/uiStore';
import { hasText } from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams, routerMock } from './stubs/expo-router';
import { openFiles, resetTabs } from './testUtils/tabs';
import { SubjectContext } from '../src/lib/workspace';
import type { Subject } from '@patch/client';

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

function sent(content: string): void {
  useChatStore.getState().applyEvent({
    type: 'chat.message',
    chatId: 'c1',
    seq: 1,
    role: 'user',
    content,
  } as never);
}

beforeEach(resetTabs);
beforeEach(async () => {
  vi.clearAllMocks();
  skillsMock.mockReset();
  resetSkillFilesCache();
  useUiStore.setState({ errors: [] } as never);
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
  // The first import of the chat screen compiles it cold.
}, 60_000);

/** The rest of an `/api/skills` answer, which always carries every field. */
const NO_DETAILS = { paths: {}, descriptions: {}, frontmatter: {} };
const SKILL_PATH = '/home/tom/project/.claude/skills/process-bits/SKILL.md';

const CHAT: Subject = { kind: 'chat', chatId: 'c1' };

function chip(name: string): React.ReactElement {
  return (
    <SubjectContext.Provider value={CHAT}>
      <SkillChipChatContext.Provider value="c1">
        <SkillChip name={name} />
      </SkillChipChatContext.Provider>
    </SubjectContext.Provider>
  );
}

describe('Skill chips in sent messages', () => {
  it('rewrites a known /skill anywhere in a sent message into a skill link, and leaves other /words alone', async () => {
    skillsMock.mockResolvedValue({
      ...NO_DETAILS,
      skills: ['process-bits'],
      paths: { 'process-bits': SKILL_PATH },
    });
    sent('/process-bits then /nothere and /process-bits again');
    const r = renderRN(<ChatDetailScreen />);
    await actAsync(flush);
    expect(skillsMock).toHaveBeenCalledWith('/home/tom/project', 'h1');
    expect(
      hasText(
        r.root,
        '[/process-bits](patch-skill:process-bits) then /nothere and [/process-bits](patch-skill:process-bits) again',
      ),
    ).toBe(true);
  });

  it('does not ask the host for skills when a sent message names none', async () => {
    sent('no skills here');
    renderRN(<ChatDetailScreen />);
    await actAsync(flush);
    expect(skillsMock).not.toHaveBeenCalled();
  });

  it('the markdown link rule draws a skill link as the chip', async () => {
    skillsMock.mockResolvedValue({
      ...NO_DETAILS,
      skills: ['process-bits'],
      paths: { 'process-bits': SKILL_PATH },
    });
    sent('/process-bits');
    renderRN(<ChatDetailScreen />);
    await actAsync(flush);
    const link = __lastRenderer().rules['link']!;
    const el = link(
      { key: 'k', attributes: { href: 'patch-skill:process-bits' } } as never,
      [],
      [],
      {} as never,
    ) as React.ReactElement<{ name: string }>;
    expect(el.type).toBe(SkillChip);
    expect(el.props.name).toBe('process-bits');
  });

  it('shows the readable name and opens SKILL.md in the editor on tap', async () => {
    skillsMock.mockResolvedValue({
      ...NO_DETAILS,
      skills: ['process-bits'],
      paths: { 'process-bits': SKILL_PATH },
    });
    const r = renderRN(chip('process-bits'));
    await actAsync(flush);
    expect(hasText(r.root, 'Process bits')).toBe(true);
    const node = findHost(r.root, byTestId('msg-skill-chip'));
    actSync(() => node.props.onPress());
    expect(openFiles(CHAT).map((f) => f.path)).toEqual([SKILL_PATH]);
  });

  it('says why on tap when the host has no file for the skill', async () => {
    skillsMock.mockResolvedValue({ ...NO_DETAILS, skills: ['process-bits'] });
    const r = renderRN(chip('process-bits'));
    await actAsync(flush);
    actSync(() => findHost(r.root, byTestId('msg-skill-chip')).props.onPress());
    expect(routerMock.push).not.toHaveBeenCalled();
    const errors = useUiStore.getState().errors;
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0])).toContain('skill not found on this host');
  });

  it('says why on tap when the skills lookup failed', async () => {
    skillsMock.mockRejectedValue(new Error('boom'));
    const r = renderRN(chip('process-bits'));
    await actAsync(flush);
    actSync(() => findHost(r.root, byTestId('msg-skill-chip')).props.onPress());
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(JSON.stringify(useUiStore.getState().errors[0])).toContain('boom');
  });

  it('one skills lookup serves every chip in the chat', async () => {
    skillsMock.mockResolvedValue({
      ...NO_DETAILS,
      skills: ['process-bits'],
      paths: { 'process-bits': SKILL_PATH },
    });
    renderRN(
      <>
        {chip('process-bits')}
        {chip('process-bits')}
        {chip('process-bits')}
      </>,
    );
    await actAsync(flush);
    expect(skillsMock).toHaveBeenCalledTimes(1);
  });

  it('a tap while the skills list is loading opens the file once it arrives', async () => {
    let answer: (v: unknown) => void = () => {};
    skillsMock.mockReturnValue(new Promise((r) => (answer = r)));
    const r = renderRN(chip('process-bits'));
    actSync(() => findHost(r.root, byTestId('msg-skill-chip')).props.onPress());
    expect(openFiles(CHAT)).toEqual([]);
    await actAsync(async () => {
      answer({ ...NO_DETAILS, skills: ['process-bits'], paths: { 'process-bits': SKILL_PATH } });
      await flush();
    });
    expect(openFiles(CHAT).map((f) => f.path)).toEqual([SKILL_PATH]);
  });
});
