// The chat bar's items button: one count for every artifact and pad, opening the list
// so an earlier artifact is one click away instead of a scroll back to find its card.

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { type ChatEventEntry, newRow, useChatStore, usePresenceStore } from '@patch/client';
import { findTab } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { AttachmentRef, WireEvent } from '@patch/wire';

function renderChat(chatId: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const artifact = (chatId: string, artifactId: string, title: string, seq: number): WireEvent =>
  ({
    type: 'chat.artifact',
    chatId,
    artifactId,
    title,
    url: `/api/chats/${chatId}/artifact/${artifactId}`,
    path: `out/${artifactId}.html`,
    ref: { kind: 'artifact', chatId, artifactId },
    updatedAt: 1_700_000_000_000,
    seq,
  }) as WireEvent;

const openItems = (): void => {
  fireEvent.click(screen.getByTestId('items-chip'));
};

describe('ChatRoute — items button', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    for (const id of [
      'c-bar-empty',
      'c-bar-multi',
      'c-bar-click',
      'c-bar-republish',
      'c-items-many',
      'c-items-archive',
    ]) {
      useChatStore.getState().show(id);
      useChatStore.getState().adoptRow(newRow(id, 'h1', '/x'));
    }
  });
  afterEach(() => {
    delete (window as unknown as { patch?: unknown }).patch;
    vi.restoreAllMocks();
  });

  it('shows no button for a chat that has published nothing', () => {
    const chatId = 'c-bar-empty';
    focusChat(chatId);
    renderChat(chatId);
    expect(screen.queryByTestId('items-chip')).not.toBeInTheDocument();
  });

  it('counts every artifact in one button and lists them newest first', () => {
    const chatId = 'c-bar-multi';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a2', 'Garden plan', 2));
    focusChat(chatId);
    renderChat(chatId);

    expect(screen.getByTestId('items-chip')).toHaveTextContent('2');
    openItems();
    const rows = screen.getAllByTestId('artifact-row');
    expect(rows[0]).toHaveTextContent('Garden plan');
    expect(rows[1]).toHaveTextContent('Bristol bus times');
  });

  it('clicking an earlier row opens that artifact', () => {
    const chatId = 'c-bar-click';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a2', 'Garden plan', 2));
    focusChat(chatId);
    renderChat(chatId);
    openItems();
    fireEvent.click(screen.getAllByTestId('artifact-row')[1]!);

    expect(
      findTab(useLayoutStore.getState(), { kind: 'artifact', chatId, artifactId: 'a1' }),
    ).toBeDefined();
  });

  it('republishing the same artifact updates its row instead of adding one', () => {
    const chatId = 'c-bar-republish';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times v2', 9));
    focusChat(chatId);
    renderChat(chatId);

    expect(screen.getByTestId('items-chip')).toHaveTextContent('1');
    openItems();
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(1);
    expect(screen.getByTestId('artifact-row')).toHaveTextContent('Bristol bus times v2');
  });

  it('200 artifacts are one button whose list pages 50 at a time', () => {
    const chatId = 'c-items-many';
    const store = useChatStore.getState();
    for (let i = 1; i <= 200; i++) store.applyEvent(artifact(chatId, `a${i}`, `Page ${i}`, i));
    focusChat(chatId);
    renderChat(chatId);

    expect(screen.getByTestId('items-chip')).toHaveTextContent('200');
    openItems();
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(50);
    expect(screen.getAllByTestId('artifact-row')[0]).toHaveTextContent('Page 200');
    fireEvent.click(screen.getByTestId('popover-show-more'));
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(100);
  });

  it('the ✕ on a popover row archives that artifact and it leaves the list', async () => {
    const archived = new Set<string>();
    const archive = vi.spyOn(api, 'archiveChatArtifacts').mockImplementation(async (_c, ids) => {
      ids.forEach((id) => archived.add(id));
      return { ok: true };
    });
    vi.spyOn(api, 'getChatArtifacts').mockImplementation(async (_c, wantArchived = false) => ({
      artifacts: wantArchived
        ? [...archived].map((artifactId) => ({
            artifactId,
            title: artifactId,
            path: `${artifactId}.html`,
            url: `/u/${artifactId}`,
            seq: 1,
            updatedAt: 1,
          }))
        : [],
    }));
    const chatId = 'c-items-archive';
    const store = useChatStore.getState();
    for (let i = 1; i <= 7; i++) store.applyEvent(artifact(chatId, `a${i}`, `Page ${i}`, i));
    focusChat(chatId);

    renderChat(chatId);
    openItems();
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(7);
    fireEvent.click(screen.getAllByTestId('artifact-archive')[0]!);

    expect(archive).toHaveBeenCalledWith(chatId, ['a7']);
    await waitFor(() => expect(screen.getAllByTestId('artifact-row')).toHaveLength(6));
  });
});

function seedDeployChat(folder = 'foo'): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'deploy',
      folder,
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      lastActivityAt: 0,
      goalSet: null,
      reminder: null,
      pendingWake: null,
      todos: [],
    },
  ]);
}

function resetTranscriptTest(): void {
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useUiStore.getState().clearToasts();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
}

describe('ChatRoute — patch_ask_human card', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    resetTranscriptTest();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function ask(args: Record<string, unknown>): void {
    seedDeployChat();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_ask_human',
      args,
      callId: 'call-1',
    });
  }

  it('shows the task with a clickable link and a copyable code, outside any tool group', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    ask({
      task: 'Open https://device.example.com/activate and enter ABCD-EFGH',
      why: 'until then the login is blocked',
    });
    renderChat('c1');
    expect(screen.getByTestId('ask-human-task').textContent).toContain('and enter ABCD-EFGH');
    expect(screen.getByTestId('ask-human-why').textContent).toContain('blocked');
    const link = screen.getByTestId('ask-human-link');
    expect(link.getAttribute('href')).toBe('https://device.example.com/activate');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.queryByTestId('tool-group')).toBeNull();
    const code = screen.getByTestId('ask-human-code');
    fireEvent.click(code);
    expect(writeText).toHaveBeenCalledWith('ABCD-EFGH');
    await vi.waitFor(() => expect(code.getAttribute('data-copied')).toBe('true'));
  });

  it('leaves a request with unreadable args as the ordinary row', () => {
    ask({ nope: true });
    renderChat('c1');
    expect(screen.queryByTestId('ask-human-card')).toBeNull();
  });
});

describe('ChatRoute — patch_report', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    resetTranscriptTest();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function call(result: { result: string; isError?: boolean }): void {
    seedDeployChat();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_report',
      args: { title: 'Morning email', body: '3 need a reply:\n\n- Ruth\n- Plumber' },
      callId: 'call-1',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      tool: 'mcp__patch__patch_report',
      callId: 'call-1',
      ...result,
    } as never);
  }

  it('draws a kept report as a card with a Report chip, title and markdown body', () => {
    call({ result: '{"ok":true,"id":"r1"}' });
    renderChat('c1');
    const card = screen.getByTestId('report-card');
    expect(card.textContent).toContain('Report');
    expect(screen.getByTestId('report-title').textContent).toBe('Morning email');
    expect(card.querySelectorAll('.md li')).toHaveLength(2);
  });

  it('draws a failed call as an ordinary tool row', () => {
    call({ result: 'report_refused', isError: true });
    renderChat('c1');
    expect(screen.queryByTestId('report-card')).toBeNull();
  });
});

describe('ChatRoute — Skill tool call', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(1_800_000_000_000);
    resetTranscriptTest();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the reason instead of a link when the skill lives outside the chat folder', async () => {
    vi.spyOn(api, 'skills').mockResolvedValue({
      skills: ['plant'],
      paths: { plant: '/home/tom/.claude/skills/plant.md' },
      descriptions: { plant: 'Sow what is in season.' },
      frontmatter: {},
    });
    seedDeployChat('/home/tom/projects/bus');
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Skill',
      args: { skill: 'plant' },
      callId: 'call-1',
    });
    renderChat('c1');

    screen.getByTestId('tool-call-summary').click();
    const reason = await screen.findByTestId('tool-call-skill-unavailable');
    expect(reason.textContent).toContain('outside this folder');
    expect(screen.queryByTestId('tool-call-skill-link')).toBeNull();
  });

  it('draws a skill it cannot open as an inert chip whose tooltip says why', async () => {
    vi.spyOn(api, 'skills').mockResolvedValue({
      skills: ['process-bits'],
      paths: { 'process-bits': '/home/tom/.claude/skills/process-bits/SKILL.md' },
      descriptions: {},
      frontmatter: {},
    });
    seedDeployChat('/home/tom/projects/bus');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: 'then run /process-bits',
    } as never);
    renderChat('c1');

    const chip = await screen.findByTestId('msg-skill-chip-inert');
    expect(chip.textContent).toBe('Process bits');
    expect(chip.getAttribute('title')).toContain('outside this folder');
    expect(screen.queryByTestId('msg-skill-link')).toBeNull();
  });
});

describe('ChatRoute — image-only message', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });

  it('renders the attachment and no empty text bubble for a user message with no text', () => {
    const chatId = 'c-img';
    const img: AttachmentRef = {
      id: '01ABC',
      name: 'image.jpg',
      mimeType: 'image/jpeg',
      kind: 'image',
    };
    useChatStore.getState().adoptRow(newRow(chatId, 'd1', '/x/folder'));
    useChatStore.getState().addLocalMessage(chatId, '', 'L1', [img]);
    focusChat(chatId);

    renderChat(chatId);

    expect(screen.getByTestId('msg-attachment-img')).toBeInTheDocument();
    expect(screen.queryByTestId('msg-content')).not.toBeInTheDocument();
  });
});

describe('ChatRoute — live voice-note (transcribing) bubble', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });

  it('renders a live "transcribing" placeholder bubble for an in-flight voice note (empty content)', () => {
    const chatId = 'c-vn';
    useChatStore.getState().adoptRow(newRow(chatId, 'd1', '/x/folder'));
    useChatStore.getState().addTranscribingMessage(chatId, 'VN1');
    focusChat(chatId);

    renderChat(chatId);

    expect(screen.getByTestId('msg-transcribing')).toBeInTheDocument();
  });

  it('once resolved, the same bubble shows the recognised text and drops the transcribing placeholder', () => {
    const chatId = 'c-vn2';
    useChatStore.getState().adoptRow(newRow(chatId, 'd1', '/x/folder'));
    useChatStore.getState().addTranscribingMessage(chatId, 'VN2');
    useChatStore.getState().resolveTranscription(chatId, 'VN2', 'check the oven');
    focusChat(chatId);

    renderChat(chatId);

    expect(screen.queryByTestId('msg-transcribing')).not.toBeInTheDocument();
    expect(screen.getByText('check the oven')).toBeInTheDocument();
  });
});

describe('repeated turn errors', () => {
  const err = (seq: number, content: string): ChatEventEntry => ({
    seq,
    kind: 'error',
    errorCode: 'handoff_overflow',
    content,
  });

  function renderWith(timeline: ChatEventEntry[]): void {
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    seedDeployChat();
    useChatStore.setState((st) => ({ timelines: { ...st.timelines, c1: timeline } }));
    renderChat('c1');
  }

  it('draws three identical consecutive errors once', () => {
    renderWith([err(1, 'limit hit'), err(2, 'limit hit'), err(3, 'limit hit')]);
    expect(screen.getAllByTestId('turn-error')).toHaveLength(1);
  });

  it('still draws a different error', () => {
    renderWith([err(1, 'limit hit'), err(2, 'other'), err(3, 'limit hit')]);
    expect(screen.getAllByTestId('turn-error')).toHaveLength(3);
  });
});
