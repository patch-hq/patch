// spec/15 § Skill autocomplete — a completed `/<skill>` becomes a chip
// anywhere in the message. The input draws it natively from the ranges its
// `parser` returns; a tap on it opens the skill's SKILL.md in the editor.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import {
  findHost,
  queryHost,
  byType,
  byTestId,
  byLabel,
  renderRN as renderRNRaw,
  update,
  actAsync,
  flush,
  flushMicrotasks,
} from './testUtils/render';
import { __clearAllMmkv } from './stubs/mmkv';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useChatStore, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { captureSends } from './testUtils/outbox';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { resetSkillFilesCache } from '../src/lib/useSkillFiles';

const { skillsSpy } = vi.hoisted(() => ({ skillsSpy: vi.fn() }));
// Message hooks have their own tests (Composer.hooks.test.tsx); here the check passes.
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));

vi.mock('../src/api/rest', () => ({
  api: { skills: skillsSpy, uploadAttachment: vi.fn() },
}));

import { Composer } from '../src/components/Composer';

let submitSpy: ReturnType<typeof vi.spyOn>;

// Tracked so `afterEach` can unmount every instance — a lingering one from a
// prior test re-renders on THIS test's own `hydrate()` call below and, now
// that the skill fetch reads `row.hostId`, can fire an extra `api.skills`
// through the same shared `skillsSpy` mock (see Composer.skills.test.tsx).
const renderers: ReactTestRenderer[] = [];
function renderRN(element: React.ReactElement): ReactTestRenderer {
  const r = renderRNRaw(element);
  renderers.push(r);
  return r;
}

/** The chip ranges the input would draw for its current text. */
function chipRanges(r: ReactTestRenderer): { type: string; start: number; length: number }[] {
  const input = findHost(r.root, byType('TextInput'));
  return input.props['parser'](input.props['value']);
}

function selectCaret(r: ReactTestRenderer, caret: number): void {
  findHost(r.root, byType('TextInput')).props['onSelectionChange']({
    nativeEvent: { selection: { start: caret, end: caret } },
  });
}

/** A tap, in the order the input reports it: the press, then the caret that press placed. */
function tapAt(r: ReactTestRenderer, caret: number): void {
  const input = findHost(r.root, byType('TextInput'));
  input.props['onPressIn']();
  input.props['onPress']();
  selectCaret(r, caret);
}

beforeEach(() => {
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  useVoiceStore.setState({
    voiceNoteChatId: null,
    voiceNoteState: 'idle',
    voiceNoteMode: 'tap',
    voiceNoteTranscript: '',
  });
  useChatStore.getState()._reset();
  // Skills are per-host (Todoist 6hfrrmrhG6GM3V36) — the fetch needs `c1`'s
  // row to carry a hostId.
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      name: 'Chat',
      folder: 'work',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      permissionMode: 'default',
    },
  ]);
  useUiStore.setState({ errors: [] });
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  submitSpy = captureSends();
  skillsSpy.mockReset();
  skillsSpy.mockResolvedValue({
    skills: ['plant'],
    descriptions: { plant: 'Sow what is in season.' },
    paths: { plant: '/home/tom/.claude/skills/plant/SKILL.md' },
  });
  resetSkillFilesCache();
  __resetRouterMock();
});

afterEach(() => {
  submitSpy.mockRestore();
  while (renderers.length > 0) {
    renderers.pop()?.unmount();
  }
});

describe('Composer — skill chips (mobile)', () => {
  it('opens the skill list mid-draft, not only at the start', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('please run /pl');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byTestId('skill-option-plant'))).toBeTruthy();
  });

  it('completing a skill mid-draft splices it in, leaving the rest of the text alone', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('please run /pl now');
      await flush();
    });
    // Cursor sits right after "pl" (the point the token was typed to) —
    // typing "now" afterwards without moving the cursor back wouldn't open
    // the menu for "/pl" at all (real typing puts the cursor where you type).
    findHost(r.root, byType('TextInput')).props['onSelectionChange']({
      nativeEvent: { selection: { start: 14, end: 14 } },
    });
    update(r, <Composer chatId="c1" folder="work" />);
    findHost(r.root, byTestId('skill-option-plant')).props['onPress']();
    update(r, <Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('please run /plant  now');
    expect(chipRanges(r)).toEqual([{ type: 'mention-user', start: 11, length: 6 }]);
  });

  it('typing the exact name then a space makes a chip without the menu', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('/plant ');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toEqual([{ type: 'mention-user', start: 0, length: 6 }]);
    expect(queryHost(r.root, byTestId('skill-menu'))).toBeNull();
  });

  it('does not chip a name still being typed (no trailing space yet)', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('/plant');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toEqual([]);
  });

  it('tapping inside a chip opens its SKILL.md in the editor', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    tapAt(r, 8);
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/hosts/[hostId]/edit',
      params: { hostId: 'd1', path: '/home/tom/.claude/skills/plant/SKILL.md' },
    });
  });

  it('a caret that no press placed opens nothing', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    selectCaret(r, 8);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('a press whose caret never moved does not open a caret that arrives with a key', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    const input = findHost(r.root, byType('TextInput'));
    input.props['onPress']();
    input.props['onKeyPress']({ nativeEvent: { key: 'ArrowLeft' } });
    selectCaret(r, 8);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('opening a chip puts the caret past its closing space, out of the `/` menu', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    tapAt(r, 8);
    update(r, <Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byType('TextInput')).props['selection']).toEqual({
      start: 11,
      end: 11,
    });
    expect(queryHost(r.root, byTestId('skill-menu'))).toBeNull();
  });

  it('a tap that leaves the caret outside every chip opens nothing', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    for (const caret of [0, 4, 10, 14]) tapAt(r, caret);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('a chip tapped when the host has no file for it says why', async () => {
    skillsSpy.mockResolvedValue({ skills: ['plant'], paths: {} });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    tapAt(r, 8);
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.map((e) => e.detail)).toContain(
      'skill not found on this host',
    );
  });

  it('a refresh that fails keeps the chips up and still reports the error', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toHaveLength(1);
    skillsSpy.mockRejectedValue(new Error('HTTP 502'));
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now /');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toHaveLength(1);
    expect(useUiStore.getState().errors.map((e) => e.detail)).toContain('HTTP 502');
  });

  it('a first load that fails leaves no chips and reports the error', async () => {
    skillsSpy.mockRejectedValue(new Error('HTTP 502'));
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now /');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toHaveLength(0);
    expect(useUiStore.getState().errors.map((e) => e.detail)).toContain('HTTP 502');
  });

  it('`/` pressed again while the host is still answering does not ask twice', async () => {
    let answer: (v: unknown) => void = () => {};
    skillsSpy.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    for (const text of ['run /', 'run /p', 'run /pl']) {
      await actAsync(async () => {
        findHost(r.root, byType('TextInput')).props['onChangeText'](text);
        await flush();
      });
      update(r, <Composer chatId="c1" folder="work" />);
    }
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run ');
      await flush();
    });
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /');
      await flush();
    });
    expect(skillsSpy).toHaveBeenCalledTimes(1);
    answer({ skills: ['plant'], paths: {} });
  });

  it('a selected range ending in a `/` token does not open the menu', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onSelectionChange']({
        nativeEvent: { selection: { start: 5, end: 10 } },
      });
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(queryHost(r.root, byTestId('skill-option-plant'))).toBeNull();
  });

  it('opening `/` asks the host again even within the minute the list is kept', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(skillsSpy).toHaveBeenCalledTimes(1);
    skillsSpy.mockResolvedValue({ skills: ['plant', 'sow'], paths: {} });
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now /s');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(skillsSpy).toHaveBeenCalledTimes(2);
    expect(findHost(r.root, byTestId('skill-option-sow'))).toBeTruthy();
  });

  it('Backspace right after a chip removes it whole, not one character', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toHaveLength(1);
    const input = findHost(r.root, byType('TextInput'));
    // Cursor right after "/plant " (position 11), collapsed selection.
    input.props['onSelectionChange']({ nativeEvent: { selection: { start: 11, end: 11 } } });
    update(r, <Composer chatId="c1" folder="work" />);
    findHost(r.root, byType('TextInput')).props['onKeyPress']({
      nativeEvent: { key: 'Backspace' },
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('run now');
  });

  it('sends exactly what is in the box, chip or not', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('please run /plant now');
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    findHost(r.root, byLabel('Send message')).props['onPress']();
    await flushMicrotasks();
    expect(submitSpy).toHaveBeenCalledTimes(1);
    const [, text] = submitSpy.mock.calls[0] as [string, string];
    expect(text).toBe('please run /plant now');
  });

  it('a chip in the initial draft renders on mount, without opening `/` first', async () => {
    useComposerDraftStore.getState()._reset();
    const { setComposerDraft } = await import('@patch/client');
    setComposerDraft('c1', 'please run /plant today');
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chipRanges(r)).toEqual([{ type: 'mention-user', start: 11, length: 6 }]);
  });
});
