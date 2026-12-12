// A note row links to the prompt it is, and a goal ruling row carries ONE link, "What the judge
// received", which opens the context sheet at that ruling.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DescribableLine } from '@patch/wire/rows';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { renderRN, findHost, queryHost, findAllHost, byTestId, actAsync } from './testUtils/render';
import type { ChatEventEntry } from '../src/stores/chatStore';
import { LineRow } from '../src/components/chat/timeline/LineRow';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({ api: {} }));

const entryOf = (line: DescribableLine, seq = 7): ChatEventEntry =>
  ({ key: 'e1', seq, kind: 'line', line }) as unknown as ChatEventEntry;
const show = (line: DescribableLine, seq?: number) =>
  renderRN(<LineRow entry={entryOf(line, seq)} line={line} chatId="c1" />);
const goal = (kind: string): DescribableLine =>
  ({
    type: 'goal',
    kind,
    index: 0,
    title: 'Ship it',
    done: 1,
    total: 3,
  }) as unknown as DescribableLine;

beforeEach(() => {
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

describe('goal rows', () => {
  it('a ruling has one link, What the judge received, which opens the sheet at that row', async () => {
    const r = show(goal('checked'), 12);
    const links = findAllHost(
      r.root,
      (n) => n.props.accessibilityRole === 'button' && n.props.testID?.endsWith('link'),
    );
    expect(links.map((l) => l.props.testID)).toEqual(['goal-judge-context-link']);
    await actAsync(() => findHost(r.root, byTestId('goal-judge-context-link')).props.onPress());
    expect(useUiStore.getState().contextSheet).toEqual({ chatId: 'c1', seq: 12 });
  });

  it('the started line has no ruling to show', () => {
    expect(queryHost(show(goal('started')).root, byTestId('goal-judge-context-link'))).toBeNull();
  });
});
