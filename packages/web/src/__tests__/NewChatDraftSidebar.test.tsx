// spec/14 § New chat drafts — the two halves of drafts, together.
//
// A new chat you typed into and did not send survives leaving the screen, and
// is listed in the sidebar's Drafts section so you can get back to it. A new
// chat with NO message is not something the user kept: never typed in, or
// typed into and then emptied again (whitespace included) are the same thing,
// so it is never listed and it is collected rather than carried around.
//
// The two pull against each other — "remember what was typed" vs "an emptied
// draft is not a draft" — so they are proved in the same file, against the real
// sidebar rather than the store alone.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseUrl } from '../layout/tabKinds.js';
import type { RefOf } from '../model/types.js';
import { NewChatTab } from './helpers/newChatTab.js';
import { Sidebar } from '../components/Sidebar.js';
import {
  useChatStore,
  usePresenceStore,
  useNewChatDraftStore,
  setHostModels,
  resetModelCatalog,
} from '@patch/client';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { newChatPath } from '../lib/newChat.js';
import { reportHost, clearHosts } from './presenceHelpers.js';

function renderNewChat(entry = '/chats/new') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { kind: _kind, ...start } = parseUrl(entry) as RefOf<'newChat'>;
  return render(
    <QueryClientProvider client={qc}>
      <NewChatTab start={start}>
        <Sidebar />
      </NewChatTab>
    </QueryClientProvider>,
  );
}

/** The ids the store currently holds, in display order. */
function draftIds(): string[] {
  return useNewChatDraftStore.getState().order;
}

describe('new-chat drafts in the sidebar', () => {
  beforeEach(() => {
    resetModelCatalog();
    setHostModels('d1', {
      status: 'ready',
      models: [{ id: 'claude-opus-5', label: 'Claude Opus 5' }],
    });
    clearHosts();
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportHost('d1', { defaultModel: 'claude-opus-5' });
    // The draft store is module-level and outlives a render, and its blob is
    // shared by every test in this file — clear both.
    window.localStorage.clear();
    for (const id of [...useNewChatDraftStore.getState().order])
      useNewChatDraftStore.getState().remove(id);
  });
  afterEach(() => {
    cleanup();
  });

  it('lists a draft that has only an attachment, titled by the file', () => {
    renderNewChat();
    const id = draftIds()[0]!;
    act(() => {
      useComposerAttachmentStore.setState({
        byKey: {
          [id]: [
            {
              key: 'k',
              name: 'plan.pdf',
              kind: 'file',
              mimeType: 'application/pdf',
              status: 'uploaded',
            },
          ],
        },
      });
    });
    const row = screen.getByTestId(`draft-row-${id}`);
    expect(row).toHaveTextContent('plan.pdf');
    act(() => useComposerAttachmentStore.getState()._reset());
  });

  it('lists a failed draft with its message and why it failed', () => {
    renderNewChat();
    const id = draftIds()[0]!;
    act(() => {
      useNewChatDraftStore.getState().markFailed(id, 'a message that must not be lost', {
        sentence: 'That host has no models yet.',
      });
    });
    const row = screen.getByTestId(`draft-row-${id}`);
    expect(row).toHaveTextContent('a message that must not be lost');
    expect(screen.getByTestId(`draft-failed-${id}`)).toHaveTextContent(
      'Failed · That host has no models yet.',
    );
  });

  it('lists a draft once it has text', () => {
    renderNewChat();
    expect(screen.queryByTestId('drafts-section')).toBeNull();

    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: 'something worth keeping' },
    });

    const section = screen.getByTestId('drafts-section');
    expect(section).toBeInTheDocument();
    // The row's title IS the text, so the draft is identifiable at a glance.
    expect(section.textContent).toContain('something worth keeping');
  });

  it('a long draft title is cut on a code point, never through the middle of an emoji', () => {
    renderNewChat();
    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: `${'a'.repeat(41)}😀${'b'.repeat(20)}` },
    });
    expect(screen.getByTestId('drafts-section').textContent).toContain(`${'a'.repeat(41)}😀…`);
  });

  it('opening a draft leaves the list in the order it was', () => {
    const store = useNewChatDraftStore.getState();
    const older = store.create('/p/older');
    store.update(older, { text: 'older', hostId: 'd1' });
    const newer = store.create('/p/newer');
    store.update(newer, { text: 'newer', hostId: 'd1' });

    renderNewChat(`/chats/new?draft=${older}`);

    expect(screen.getByTestId('composer-input')).toHaveValue('older');
    const rows = [...screen.getByTestId('drafts-section').querySelectorAll('.draft-row')];
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      `draft-row-${newer}`,
      `draft-row-${older}`,
    ]);
  });

  it('typed then deleted is NOT a draft — the row goes with the text', () => {
    renderNewChat();
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: 'never mind' } });
    expect(screen.getByTestId('drafts-section')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '' } });
    expect(screen.queryByTestId('drafts-section')).toBeNull();
  });

  it('whitespace-only is NOT a draft — it never gets a row', () => {
    renderNewChat();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '    \n ' } });
    expect(screen.queryByTestId('drafts-section')).toBeNull();
  });

  it('an emptied new chat is collected, not carried, when the next one starts', () => {
    renderNewChat();
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'typed' } });
    fireEvent.change(input, { target: { value: '   ' } });
    const emptied = draftIds();
    expect(emptied).toHaveLength(1);

    // What the `+ New chat` button (and the header's New chat icon) does.
    newChatPath();

    expect(draftIds()).toHaveLength(1);
    expect(draftIds()).not.toContain(emptied[0]);
  });

  it('a draft WITH text survives starting another new chat', () => {
    renderNewChat();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'keep me' } });
    const kept = draftIds()[0]!;

    newChatPath();

    expect(draftIds()).toContain(kept);
    expect(useNewChatDraftStore.getState().drafts[kept]!.text).toBe('keep me');
  });

  it('reopening a draft restores its unsent text', () => {
    renderNewChat();
    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: 'half a thought' },
    });
    const id = draftIds()[0]!;
    cleanup();

    // Coming back to it — the sidebar row's link, and what a reload lands on.
    renderNewChat(`/chats/new?draft=${id}`);
    expect(screen.getByTestId('composer-input')).toHaveValue('half a thought');
  });

  it('opening a new chat collects blank drafts left behind earlier', () => {
    const stale = useNewChatDraftStore.getState().create();
    useNewChatDraftStore.getState().update(stale, { text: '   ' });
    expect(draftIds()).toContain(stale);

    renderNewChat();

    expect(draftIds()).not.toContain(stale);
    expect(screen.queryByTestId('drafts-section')).toBeNull();
  });

  it('opening a new chat leaves a real draft from earlier alone', () => {
    const real = useNewChatDraftStore.getState().create();
    useNewChatDraftStore.getState().update(real, { text: 'from yesterday' });

    renderNewChat();

    expect(draftIds()).toContain(real);
    expect(screen.getByTestId(`draft-row-${real}`)).toBeInTheDocument();
  });
});
