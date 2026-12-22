// A note row links to the prompt it is.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DescribableLine } from '@patch/wire/rows';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { renderRN, findHost, queryHost, byTestId, actAsync } from './testUtils/render';
import { type ChatEventEntry } from '@patch/client';
import { LineRow } from '../src/components/chat/timeline/LineRow';
import { useUiStore } from '../src/stores/uiStore';
import { mockClientApi } from './testUtils/mockClientApi';
import { routerMock, __resetRouterMock } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({ api: {} }));

const entryOf = (line: DescribableLine, seq = 7): ChatEventEntry =>
  ({ key: 'e1', seq, kind: 'line', line }) as unknown as ChatEventEntry;
const show = (line: DescribableLine, seq?: number) =>
  renderRN(<LineRow entry={entryOf(line, seq)} line={line} chatId="c1" />);
beforeEach(() => {
  mockClientApi({ getDelegateHistory: vi.fn(async () => ({ events: [] })) });
  __resetRouterMock();
  useUiStore.setState({ contextSheet: null });
});

describe('note rows', () => {
  const noted = PROMPT_CATALOGUE.all.find((e) => e.noteLabel?.prefix !== true && e.noteLabel)!;

  it('link to the prompt whose label they carry', async () => {
    const line = {
      type: 'note',
      label: noted.noteLabel!.text,
      text: 'x',
    } as unknown as DescribableLine;
    const r = show(line);
    await actAsync(() => findHost(r.root, byTestId('note-prompt-link')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: expect.any(String) },
    });
  });

  it('a note no prompt declares carries no link', () => {
    const line = {
      type: 'note',
      label: 'No such note label',
      text: 'x',
    } as unknown as DescribableLine;
    expect(queryHost(show(line).root, byTestId('note-prompt-link'))).toBeNull();
  });
});

const goal = (kind: string): DescribableLine =>
  ({
    type: 'goal',
    kind,
    index: 0,
    title: 'Ship it',
    done: 1,
    total: 3,
  }) as unknown as DescribableLine;

describe('goal rows', () => {
  it('a check with a judge chat has one link, Open, which reads that chat read-only', async () => {
    const line = { ...goal('checked'), verdict: 'waiting', judgeChatId: 'j1' } as DescribableLine;
    const r = show(line, 12);
    await actAsync(() => findHost(r.root, byTestId('goal-judge-open')).props.onPress());
    expect(findHost(r.root, byTestId('goal-judge-sheet'))).toBeTruthy();
  });

  it('the started line has no judge to open', () => {
    expect(queryHost(show(goal('started')).root, byTestId('goal-judge-open'))).toBeNull();
  });
});
