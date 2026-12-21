// "What the agent received": items grouped by source, a grade chip on each, the text loaded through
// the host relay, Patch's own prompts linking to their entry, a user's file with its path, a third
// party's with its origin, an ACP chat's "not sent" marks, and a capture that failed saying why.

import type { ChatContextAnswer } from '@patch/client';
import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ContextItem, ContextManifest } from '@patch/wire';
import { api } from '../src/api/rest';
import { ContextSheet } from '../src/components/chat/ContextSheet';
import { useUiStore } from '../src/stores/uiStore';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({ api: { chatContext: vi.fn(), chatContextText: vi.fn() } }));

const item = (over: Partial<ContextItem>): ContextItem => ({
  id: 'x',
  kind: 'patch_prompt',
  owner: 'patch',
  grade: 'exact',
  label: 'X',
  source: '',
  ...over,
});

const answer = (
  items: ContextItem[],
  over: Partial<ChatContextAnswer> = {},
  manifest: Partial<ContextManifest> = {},
): ChatContextAnswer => ({
  chatId: 'c1',
  context: {
    seq: 5,
    hash: 'h',
    manifest: { provider: 'claude', capturedAt: 1_700_000_000_000, items, ...manifest },
  },
  captures: [{ seq: 5, hash: 'h', capturedAt: 1_700_000_000_000 }],
  judgeRulings: [],
  ...over,
});

const SHA = 'a'.repeat(64);

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const get = (r: R, id: string): ReturnType<typeof findHost> => findHost(r.root, byTestId(id));
const query = (r: R, id: string): ReturnType<typeof queryHost> => queryHost(r.root, byTestId(id));

async function open(a: ChatContextAnswer | Error, seq?: number): Promise<R> {
  vi.mocked(api.chatContext).mockImplementation(async () => {
    if (a instanceof Error) throw a;
    return a;
  });
  useUiStore.setState({ contextSheet: { chatId: 'c1', ...(seq === undefined ? {} : { seq }) } });
  const r = renderRN(<ContextSheet />);
  mounted.push(r);
  await flush();
  return r;
}

beforeEach(() => {
  __resetRouterMock();
  vi.mocked(api.chatContext).mockReset();
  vi.mocked(api.chatContextText).mockReset();
});

afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted by the test
    }
  }
  useUiStore.setState({ contextSheet: null });
});

describe('ContextSheet', () => {
  it('is nothing until it is opened, and Close takes it down', async () => {
    const r = renderRN(<ContextSheet />);
    mounted.push(r);
    expect(query(r, 'context-sheet')).toBeNull();
    const o = await open(answer([]));
    expect(get(o, 'context-sheet')).toBeTruthy();
    await actAsync(() => get(o, 'context-sheet-scrim').props.onPress());
    expect(useUiStore.getState().contextSheet).toBeNull();
  });

  it('groups items by source, each with its owner and a grade chip', async () => {
    const r = await open(
      answer([
        item({ id: 'prompt.agent.tools-guidance', label: 'Patch tools guidance' }),
        item({
          id: 'file.CLAUDE.md',
          kind: 'file',
          owner: 'user',
          grade: 'listed',
          label: 'CLAUDE.md',
        }),
        item({
          id: 'mcp.github',
          kind: 'mcp_server',
          owner: 'third_party',
          grade: 'listed',
          label: 'github',
          source: 'npx github-mcp',
        }),
        item({
          id: 'provider.preset',
          kind: 'provider',
          owner: 'provider',
          grade: 'not_visible',
          label: 'Claude Code system prompt',
        }),
      ]),
    );
    for (const g of ['Patch instructions', 'Files and skills', 'MCP servers', "Provider's own"]) {
      expect(get(r, `context-group-${g}`)).toBeTruthy();
    }
    expect(textOf(get(r, 'context-item-prompt.agent.tools-guidance-grade'))).toBe('Exact');
    expect(textOf(get(r, 'context-item-file.CLAUDE.md-grade'))).toBe('Listed');
    expect(textOf(get(r, 'context-item-file.CLAUDE.md-owner'))).toBe('You');
    expect(textOf(get(r, 'context-item-provider.preset-grade'))).toBe('Not visible');
    // A third party's server shows where it came from.
    expect(textOf(get(r, 'context-item-mcp.github'))).toContain('npx github-mcp');
  });

  it('a Patch prompt links to its entry in Prompts and opens to the catalogue text when unedited', async () => {
    const r = await open(
      answer([
        item({
          id: 'prompt.agent.tools-guidance',
          label: 'Patch tools guidance',
          promptId: 'agent.tools-guidance',
        }),
      ]),
    );
    await actAsync(() => get(r, 'context-item-prompt.agent.tools-guidance-toggle').props.onPress());
    expect(textOf(get(r, 'context-item-prompt.agent.tools-guidance-text'))).not.toBe('');
    await actAsync(() => get(r, 'context-item-prompt.agent.tools-guidance-prompt').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: 'agent.tools-guidance' },
    });
    // Following the link takes the sheet down.
    expect(useUiStore.getState().contextSheet).toBeNull();
  });

  it('a user file shows its path and its text, loaded from the host through the server', async () => {
    vi.mocked(api.chatContextText).mockResolvedValue('# My rules\nBe brief.');
    const r = await open(
      answer([
        item({
          id: 'file.a',
          kind: 'file',
          owner: 'user',
          grade: 'listed',
          label: 'CLAUDE.md (user)',
          source: '/Users/me/.claude/CLAUDE.md',
          hash: SHA,
          bytes: 20,
        }),
      ]),
    );
    expect(textOf(get(r, 'context-item-file.a'))).toContain('/Users/me/.claude/CLAUDE.md');
    expect(api.chatContextText).not.toHaveBeenCalled();
    await actAsync(async () => {
      get(r, 'context-item-file.a-toggle').props.onPress();
      await flush();
    });
    expect(textOf(get(r, 'context-item-file.a-text'))).toBe('# My rules\nBe brief.');
    expect(api.chatContextText).toHaveBeenCalledWith('c1', SHA);
  });

  it('an offline host says so where the text would be', async () => {
    vi.mocked(api.chatContextText).mockRejectedValue(
      Object.assign(new Error('x'), { body: { message: 'd1 is offline' } }),
    );
    const r = await open(
      answer([
        item({ id: 'file.a', kind: 'file', owner: 'user', grade: 'listed', label: 'f', hash: SHA }),
      ]),
    );
    await actAsync(async () => {
      get(r, 'context-item-file.a-toggle').props.onPress();
      await flush();
    });
    expect(textOf(get(r, 'context-item-file.a-text-error'))).toBe('d1 is offline');
  });

  it('an ACP chat lists the prompts that were not sent, and why', async () => {
    const r = await open(
      answer(
        [
          item({
            id: 'prompt.agent.tools-guidance',
            kind: 'not_sent',
            label: 'Patch tools guidance',
            reason: 'ACP agents take no system prompt',
          }),
        ],
        {},
        { provider: 'acp' },
      ),
    );
    expect(textOf(get(r, 'context-item-prompt.agent.tools-guidance-grade'))).toBe('Not sent');
    expect(textOf(get(r, 'context-item-prompt.agent.tools-guidance-reason'))).toBe(
      'ACP agents take no system prompt',
    );
  });

  it('a capture that failed is Unavailable with its error, never an empty success', async () => {
    const r = await open(
      answer([
        item({
          id: 'file.b',
          kind: 'file',
          owner: 'user',
          grade: 'listed',
          label: 'MEMORY.md',
          error: 'EACCES: permission denied',
        }),
      ]),
    );
    expect(textOf(get(r, 'context-item-file.b-grade'))).toBe('Unavailable');
    expect(textOf(get(r, 'context-item-file.b-error'))).toContain('EACCES');
  });

  it('a whole capture that failed says so', async () => {
    const r = await open(answer([], {}, { error: 'could not read the options' }));
    expect(textOf(get(r, 'context-unavailable'))).toContain(
      'Context details unavailable: could not read the options',
    );
  });

  it('a chat with no capture says so, and a server error is shown', async () => {
    const none = await open(answer([], { context: null, captures: [] }));
    expect(get(none, 'context-none')).toBeTruthy();
    const err = await open(Object.assign(new Error('x'), { body: { message: 'no such chat' } }));
    expect(textOf(get(err, 'context-error'))).toContain(
      'Context details unavailable: no such chat',
    );
  });

  it('opened from a goal row, it opens the ruling that row came from, with its prompt', async () => {
    vi.mocked(api.chatContextText).mockResolvedValue('RULE ON THESE GOALS');
    const ruling = (rulingId: string, seq: number, promptHash: string) => ({
      chatId: 'c1',
      seq,
      rulingId,
      at: 1_700_000_000_000 + seq,
      model: 'claude-haiku-5-5',
      strictness: 'review',
      promptHash,
      promptBytes: 19,
      tools: ['Read', 'Grep'],
      history: { chatId: 'c1', throughSeq: seq - 1 },
    });
    const r = await open(
      answer([item({ id: 'agent.tools-guidance', label: 'Patch tools guidance' })], {
        judgeRulings: [ruling('r1', 4, SHA), ruling('r2', 9, 'b'.repeat(64))],
      } as never),
      6,
    );
    // What the row asked about comes first: the judge's group, led by that row's ruling.
    const order = (prefix: string): string[] =>
      r.root
        .findAll(
          (n) => typeof n.type === 'string' && String(n.props.testID ?? '').startsWith(prefix),
        )
        .map((n) => String(n.props.testID))
        .filter((id) => /^context-(group|ruling)-[^-]+$/.test(id));
    expect(order('context-group-')[0]).toBe('context-group-judge');
    expect(order('context-ruling-')).toEqual(['context-ruling-r1', 'context-ruling-r2']);
    expect(textOf(get(r, 'context-ruling-r1-text'))).toBe('RULE ON THESE GOALS');
    expect(textOf(get(r, 'context-ruling-r1-history'))).toContain('3');
    // The other ruling is listed but stays closed.
    expect(get(r, 'context-ruling-r2')).toBeTruthy();
    expect(query(r, 'context-ruling-r2-text')).toBeNull();
    await actAsync(() => get(r, 'context-ruling-r1-prompt').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: 'goal.judge.core' },
    });
  });
});
