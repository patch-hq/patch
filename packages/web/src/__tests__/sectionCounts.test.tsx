// useSectionCounts — spec/04 § Section counts. The counts are asked for again
// when the server says chats moved between sections, and when the connection
// comes back, not by watching the chat store.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type Counts = {
  hidden: number;
  archived: number;
  snoozed: number;
  deleted: number;
  automations: number;
};
const chatSectionCounts = vi.fn<() => Promise<Counts>>();

vi.mock('../api/rest.js', () => ({ api: { chatSectionCounts } }));

const { useSectionCounts } = await import('../lib/sectionCounts.js');
const { announceChatsMoved } = await import('../lib/chatsMoved.js');
const { useSidebarStore } = await import('../stores/sidebarStore.js');
const { usePresenceStore } = await import('../stores/presenceStore.js');

const counts = (archived: number): Counts => ({
  hidden: 0,
  archived,
  snoozed: 0,
  deleted: 0,
  automations: 0,
});

function Probe(): null {
  useSectionCounts();
  return null;
}

function mount(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Probe />
    </QueryClientProvider>,
  );
}

describe('useSectionCounts', () => {
  beforeEach(() => {
    chatSectionCounts.mockReset();
    useSidebarStore.setState({ sectionCounts: null });
    usePresenceStore.getState().setConnection('connected');
  });

  it('puts the counts in the store, and asks again when chats moved', async () => {
    chatSectionCounts.mockResolvedValueOnce(counts(1)).mockResolvedValueOnce(counts(5));
    mount();
    await waitFor(() => expect(useSidebarStore.getState().sectionCounts?.archived).toBe(1));
    act(() => announceChatsMoved());
    await waitFor(() => expect(useSidebarStore.getState().sectionCounts?.archived).toBe(5));
    expect(chatSectionCounts).toHaveBeenCalledTimes(2);
  });

  it('asks again when the connection comes back, since a hint sent meanwhile is gone', async () => {
    chatSectionCounts.mockResolvedValueOnce(counts(1)).mockResolvedValueOnce(counts(2));
    mount();
    await waitFor(() => expect(chatSectionCounts).toHaveBeenCalledTimes(1));
    act(() => usePresenceStore.getState().setConnection('reconnecting'));
    act(() => usePresenceStore.getState().setConnection('connected'));
    await waitFor(() => expect(useSidebarStore.getState().sectionCounts?.archived).toBe(2));
  });

  it('refuses a malformed answer rather than drawing a 0', async () => {
    chatSectionCounts.mockResolvedValue({ ...counts(1), archived: undefined as never });
    mount();
    await waitFor(() => expect(chatSectionCounts).toHaveBeenCalled());
    expect(useSidebarStore.getState().sectionCounts).toBeNull();
  });
});
