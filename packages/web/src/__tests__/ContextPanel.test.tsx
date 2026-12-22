// "What the agent received": items grouped by source, a grade chip on each, the text loaded through
// the host relay, Patch's own prompts linking to their entry, a user's file with its path, a third
// party's with its origin, an ACP chat's "not sent" marks, and a capture that failed saying why.

import type { ChatContextAnswer } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ContextItem, ContextManifest } from '@patch/wire';
import { api } from '../api/rest.js';
import { ContextPanel } from '../components/ContextPanel.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusChat } from './helpers/focusChat.js';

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

function mount(a: ChatContextAnswer | Error, seq?: number): void {
  vi.spyOn(api, 'chatContext').mockImplementation(async () => {
    if (a instanceof Error) throw a;
    return a;
  });
  focusChat('c1');
  useUiStore.setState({ contextPanel: { chatId: 'c1', ...(seq === undefined ? {} : { seq }) } });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ContextPanel />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.setState({ contextPanel: null });
});

describe('ContextPanel', () => {
  it('groups items by source, each with its owner and a grade chip', async () => {
    mount(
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
    expect(await screen.findByTestId('context-group-Patch instructions')).toBeTruthy();
    expect(screen.getByTestId('context-group-Files and skills')).toBeTruthy();
    expect(screen.getByTestId('context-group-MCP servers')).toBeTruthy();
    expect(screen.getByTestId("context-group-Provider's own")).toBeTruthy();
    expect(screen.getByTestId('context-item-prompt.agent.tools-guidance-grade').textContent).toBe(
      'Exact',
    );
    expect(screen.getByTestId('context-item-file.CLAUDE.md-grade').textContent).toBe('Listed');
    expect(screen.getByTestId('context-item-file.CLAUDE.md-owner').textContent).toBe('You');
    expect(screen.getByTestId('context-item-provider.preset-grade').textContent).toBe(
      'Not visible',
    );
    // A third party's server shows where it came from.
    expect(screen.getByTestId('context-item-mcp.github').textContent).toContain('npx github-mcp');
  });

  it('a Patch prompt links to its entry and opens to the catalogue text when unedited', async () => {
    mount(
      answer([
        item({
          id: 'prompt.agent.tools-guidance',
          label: 'Patch tools guidance',
          promptId: 'agent.tools-guidance',
        }),
      ]),
    );
    const link = await screen.findByTestId('context-item-prompt.agent.tools-guidance-prompt');
    expect(link.getAttribute('href')).toBe('/app/settings/prompts?prompt=agent.tools-guidance');
    fireEvent.click(screen.getByTestId('context-item-prompt.agent.tools-guidance-toggle'));
    expect(
      screen.getByTestId('context-item-prompt.agent.tools-guidance-text').textContent,
    ).not.toBe('');
  });

  it('a user file shows its path and its text, loaded from the host through the server', async () => {
    const text = vi.spyOn(api, 'chatContextText').mockResolvedValue('# My rules\nBe brief.');
    mount(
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
    expect((await screen.findByTestId('context-item-file.a')).textContent).toContain(
      '/Users/me/.claude/CLAUDE.md',
    );
    expect(text).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('context-item-file.a-toggle'));
    expect((await screen.findByTestId('context-item-file.a-text')).textContent).toBe(
      '# My rules\nBe brief.',
    );
    expect(text).toHaveBeenCalledWith('c1', SHA);
  });

  it('an offline host says so where the text would be', async () => {
    vi.spyOn(api, 'chatContextText').mockRejectedValue(
      Object.assign(new Error('x'), { body: { message: 'd1 is offline' } }),
    );
    mount(
      answer([
        item({ id: 'file.a', kind: 'file', owner: 'user', grade: 'listed', label: 'f', hash: SHA }),
      ]),
    );
    fireEvent.click(await screen.findByTestId('context-item-file.a-toggle'));
    expect((await screen.findByTestId('context-item-file.a-text-error')).textContent).toBe(
      'd1 is offline',
    );
  });

  it('an ACP chat’s panel lists the prompts that were not sent, and why', async () => {
    mount(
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
    expect(
      (await screen.findByTestId('context-item-prompt.agent.tools-guidance-grade')).textContent,
    ).toBe('Not sent');
    expect(screen.getByTestId('context-item-prompt.agent.tools-guidance-reason').textContent).toBe(
      'ACP agents take no system prompt',
    );
  });

  it('a capture that failed is Unavailable with its error, never an empty success', async () => {
    mount(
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
    expect((await screen.findByTestId('context-item-file.b-grade')).textContent).toBe(
      'Unavailable',
    );
    expect(screen.getByTestId('context-item-file.b-error').textContent).toContain('EACCES');
  });

  it('a whole capture that failed says so', async () => {
    mount(answer([], {}, { error: 'could not read the options' }));
    expect((await screen.findByTestId('context-unavailable')).textContent).toBe(
      'Context details unavailable: could not read the options',
    );
  });

  it('a chat with no capture says so, and a server error is shown', async () => {
    mount(answer([], { context: null, captures: [] }));
    expect(await screen.findByTestId('context-none')).toBeTruthy();
    cleanup();
    mount(Object.assign(new Error('x'), { body: { message: 'no such chat' } }));
    expect((await screen.findByTestId('context-error')).textContent).toBe(
      'Context details unavailable: no such chat',
    );
  });

  it('opened from a goal row, it shows the ruling that row came from, with its prompt', async () => {
    vi.spyOn(api, 'chatContextText').mockResolvedValue('RULE ON THESE GOALS');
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
    mount(answer([], { judgeRulings: [ruling('r1', 4, SHA), ruling('r2', 9, 'b'.repeat(64))] }), 6);
    const first = await screen.findByTestId('context-ruling-r1');
    expect(first.getAttribute('aria-current')).toBe('location');
    expect((await screen.findByTestId('context-ruling-r1-text')).textContent).toBe(
      'RULE ON THESE GOALS',
    );
    expect(screen.getByTestId('context-ruling-r1-history').textContent).toContain('3');
    expect(screen.getByTestId('context-ruling-r1-prompt').getAttribute('href')).toBe(
      '/app/settings/prompts?prompt=goal.judge.core',
    );
    expect(screen.getByTestId('context-ruling-r2').getAttribute('aria-current')).toBeNull();
  });

  it('closes with its button, and not for another chat', async () => {
    mount(answer([item({})]));
    await screen.findByTestId('context-panel');
    fireEvent.click(screen.getByTestId('context-panel-close'));
    await waitFor(() => expect(useUiStore.getState().contextPanel).toBeNull());
    expect(screen.queryByTestId('context-panel')).toBeNull();
    act(() => useUiStore.setState({ contextPanel: { chatId: 'other' } }));
    await waitFor(() => expect(useUiStore.getState().contextPanel).toBeNull());
  });
});
