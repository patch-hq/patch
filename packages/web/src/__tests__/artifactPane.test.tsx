// spec/14 § Artifacts — an artifact tab holds only the chat and artifact ids; the
// server says where the page is served.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { JSX } from 'react';
import { api } from '../api/rest.js';
import { ArtifactPane } from '../components/ArtifactPane.js';
import * as newWindow from '../lib/newWindow.js';
import { ApiError, PAGE_QUIET_MS, useChatStore, usePresenceStore } from '@patch/client';
import { mediaApi } from '../../../client/dist/rest/endpoints/media.js';
import type { WireEvent } from '@patch/wire';

const chatId = 'chat_a';
const url = `/api/chats/${chatId}/artifact/abc?sig=s`;

function render(node: JSX.Element): ReturnType<typeof rtlRender> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const pane = <ArtifactPane chatId={chatId} artifactId="abc" />;

describe('ArtifactPane', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getChatArtifact').mockImplementation(async (c, a) => ({
      artifactId: a,
      title: 'Bus times',
      path: 'out/buses.html',
      url: `/api/chats/${c}/artifact/${a}?sig=s`,
    }));
    useChatStore.getState()._reset();
    useChatStore.getState().show('chat_a');
    useChatStore.getState().applyEvent({
      type: 'chat.artifact',
      chatId,
      artifactId: 'abc',
      title: 'Bus times',
      url,
      path: 'out/buses.html',
      updatedAt: 1,
      seq: 1,
    } as WireEvent);
  });

  it('asks the server for the URL and says so when it cannot', async () => {
    vi.spyOn(api, 'getChatArtifact').mockRejectedValue(new Error('gone'));
    render(pane);
    expect(await screen.findByTestId('artifact-pane-error')).toHaveTextContent('gone');
  });

  it('offers Retry when it cannot, and is waiting, not failed, with the link down', async () => {
    const get = vi.spyOn(api, 'getChatArtifact').mockRejectedValueOnce(new Error('gone'));
    render(pane);
    await screen.findByTestId('artifact-pane-error');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(screen.getByTestId('load-waiting')).toHaveTextContent("Opens when you're back online");
    act(() => usePresenceStore.getState().setConnection('connected'));
    get.mockImplementation(async (c, a) => ({
      artifactId: a,
      title: 'Bus times',
      path: 'out/buses.html',
      url: `/api/chats/${c}/artifact/${a}?sig=s`,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('artifact-pane-frame')).toBeInTheDocument();
  });

  it('shows title and file, and loads the linked artifact page in a sandboxed frame', async () => {
    render(pane);
    await screen.findByTestId('artifact-pane-frame');
    expect(screen.getByTestId('artifact-pane-address')).toHaveTextContent('Bus times');
    expect(screen.getByTestId('artifact-pane-address')).toHaveTextContent('out/buses.html');
    const frame = screen.getByTestId('artifact-pane-frame') as HTMLIFrameElement;
    // The stored `?sig=` opens nothing and is dropped.
    expect(frame.src).toContain(`/api/chats/${chatId}/artifact/abc?link=write`);
    expect(frame.src).not.toContain('sig=');
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts');
    // A title attribute would pop a native tooltip while hovering the page itself.
    expect(frame.hasAttribute('title')).toBe(false);
    expect(frame.getAttribute('aria-label')).toBe('Bus times');
  });

  it('opens in the real browser with the link that can save the page state', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(pane);
    await screen.findByTestId('artifact-pane-frame');
    fireEvent.click(screen.getByTestId('artifact-pane-external'));
    expect(String(open.mock.calls[0]![0])).toMatch(
      /\/api\/chats\/chat_a\/artifact\/abc\?link=write$/,
    );
    open.mockRestore();
  });

  it('leaves the page to reload itself when it is republished', async () => {
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const set = vi.fn();
    Object.defineProperty(frame, 'src', { configurable: true, get: () => 'x', set });
    vi.mocked(mediaApi.viewArtifact).mockClear();
    act(() =>
      useChatStore.getState().applyEvent({
        type: 'chat.artifact',
        chatId,
        artifactId: 'abc',
        title: 'Later bus times',
        url,
        path: 'out/buses.html',
        updatedAt: 2,
        seq: 2,
      } as WireEvent),
    );
    expect(screen.getByTestId('artifact-pane-address')).toHaveTextContent('Later bus times');
    expect(mediaApi.viewArtifact).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  const askFirst = (): void =>
    void vi
      .spyOn(mediaApi, 'artifactSends')
      .mockRejectedValue(
        new ApiError(403, 'ask_first', { error: 'ask_first', why: 'changed', version: 'v1' }),
      );
  const waited = { timeout: PAGE_QUIET_MS + 2000 };

  it('says in one line what the page sent by itself, and shows it on a press', async () => {
    const sends = vi.spyOn(mediaApi, 'artifactSends').mockResolvedValue(null);
    const set = vi.spyOn(mediaApi, 'setArtifactSends').mockResolvedValue(null);
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const source = frame.contentWindow;
    for (const id of ['x1', 'x2']) {
      const data = { type: 'patch:artifact-action', id, text: `Done ${id}` };
      act(() => void window.dispatchEvent(new MessageEvent('message', { source, data })));
    }
    expect(screen.getByRole('status')).toHaveTextContent('2 changes waiting');
    await waitFor(
      () => expect(screen.getByRole('status')).toHaveTextContent('2 changes sent'),
      waited,
    );
    expect(sends.mock.calls).toEqual([[chatId, 'abc', { id: 'x2', text: 'Done x1\nDone x2' }]]);
    expect(screen.queryByTestId('page-ask')).toBeNull();
    expect(screen.queryByTestId('page-sends-text')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 changes sent' }));
    expect(screen.getByTestId('page-sends-text')).toHaveTextContent('Done x1Done x2');
    fireEvent.click(screen.getByRole('button', { name: 'Ask first' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith(chatId, 'abc', { on: false }));
    await waitFor(() => expect(screen.queryByTestId('page-sends')).toBeNull());
  });

  it('sends what a page asks only when the user presses Send outside the frame', async () => {
    askFirst();
    const act_ = vi.spyOn(mediaApi, 'actOnArtifact').mockResolvedValue(null);
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const said = {
      type: 'patch:artifact-action',
      id: 'x1',
      text: 'Step done {"step":"peel"}',
    };
    const say = (source: Window): void =>
      act(() => void window.dispatchEvent(new MessageEvent('message', { source, data: said })));
    say(window);
    expect(screen.queryByTestId('page-sends')).toBeNull();
    say(frame.contentWindow as Window);
    const shown = await screen.findByTestId('page-ask-text', {}, waited);
    expect(shown).toHaveTextContent(`Changed outside Patch${said.text}`);
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    await waitFor(() => expect(send).toBeEnabled());
    expect(act_).not.toHaveBeenCalled();
    fireEvent.click(send);
    const { id, text } = said;
    await waitFor(() => expect(act_).toHaveBeenCalledWith(chatId, 'abc', { id, text }));
    await waitFor(() => expect(screen.queryByTestId('page-ask')).toBeNull());
  });

  it('keeps Send off until the end of a long text has been scrolled into view', async () => {
    askFirst();
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    const data = { type: 'patch:artifact-action', id: 'x2', text: 'long' };
    const source = frame.contentWindow;
    act(() => void window.dispatchEvent(new MessageEvent('message', { source, data })));
    await screen.findByTestId('page-ask', {}, waited);
    await act(() => new Promise((done) => setTimeout(done, 700)));
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    const text = screen.getByTestId('page-ask-text');
    text.scrollTop = 900;
    fireEvent.scroll(text);
    expect(send).toBeEnabled();
    height.mockRestore();
  });

  it('asks for a new link on reload', async () => {
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    vi.mocked(mediaApi.viewArtifact).mockResolvedValue({
      url: `/api/chats/${chatId}/artifact/abc?link=again`,
    });
    fireEvent.click(screen.getByTestId('artifact-pane-reload'));
    await waitFor(() => expect(frame.src).toContain('link=again'));
  });

  it('gives the page a new link when it says its own is running out', async () => {
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    vi.mocked(mediaApi.viewArtifact).mockResolvedValue({
      url: `/api/chats/${chatId}/artifact/abc?link=again`,
    });
    const data = { type: 'patch:artifact-relink' };
    const source = frame.contentWindow;
    act(() => void window.dispatchEvent(new MessageEvent('message', { source, data })));
    await waitFor(() => expect(frame.src).toContain('link=again'));
  });

  it('shows why the server refused a link, and frames nothing', async () => {
    vi.mocked(mediaApi.viewArtifact).mockRejectedValue(new Error('artifact not found'));
    render(pane);
    expect(await screen.findByTestId('file-link-error')).toHaveTextContent('artifact not found');
    expect(screen.queryByTestId('artifact-pane-frame')).toBeNull();
    expect(screen.getByTestId('artifact-pane-external')).toBeDisabled();
  });

  it('reloads with a new link once sharing is turned off', async () => {
    vi.spyOn(api, 'getArtifactShare').mockResolvedValue({ url: '/api/chats/c/artifact/a?link=s' });
    vi.spyOn(api, 'setArtifactShare').mockResolvedValue({ url: null });
    render(pane);
    await screen.findByTestId('artifact-pane-frame');
    fireEvent.click(screen.getByTestId('artifact-pane-share'));
    await screen.findByTestId('artifact-share-url');
    vi.mocked(mediaApi.viewArtifact).mockClear();
    fireEvent.click(screen.getByTestId('artifact-share-toggle'));
    await waitFor(() => expect(mediaApi.viewArtifact).toHaveBeenCalledWith(chatId, 'abc'));
  });
});

describe('artifact scroll position', () => {
  it('is restored to the page after the tab is left and reopened', async () => {
    const first = render(<ArtifactPane chatId={chatId} artifactId="scroll1" />);
    const f1 = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: f1.contentWindow as Window,
          data: { type: 'patch:artifact-scroll', at: { '#steps': [0, 420] } },
        }),
      );
    });
    first.unmount();
    render(<ArtifactPane chatId={chatId} artifactId="scroll1" />);
    const f2 = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const post = vi.fn();
    Object.defineProperty(f2, 'contentWindow', {
      configurable: true,
      value: { postMessage: post },
    });
    fireEvent.load(f2);
    expect(post).toHaveBeenCalledWith(
      { type: 'patch:artifact-restore-scroll', at: { '#steps': [0, 420] } },
      '*',
    );
  });
});

describe('artifact new window', () => {
  it('the artifact tab has an Open in new window button', async () => {
    const spy = vi.spyOn(newWindow, 'openRefInNewWindow').mockImplementation(() => {});
    render(pane);
    fireEvent.click(await screen.findByTestId('artifact-pane-new-window'));
    expect(spy).toHaveBeenCalledWith({ kind: 'artifact', chatId, artifactId: 'abc' });
    spy.mockRestore();
  });
});

describe('artifact find in page', () => {
  async function openFind(): Promise<{ post: ReturnType<typeof vi.fn>; frame: HTMLIFrameElement }> {
    render(<ArtifactPane chatId={chatId} artifactId="find1" />);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', {
      configurable: true,
      value: { postMessage: post },
    });
    return { post, frame };
  }

  it('opens on ⌘F from the page and sends each query and step to it', async () => {
    const { post, frame } = await openFind();
    expect(screen.queryByTestId('artifact-find')).toBeNull();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frame.contentWindow as Window,
          data: { type: 'patch:artifact-find-open' },
        }),
      );
    });
    const input = screen.getByTestId('artifact-find-input');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'bus' } });
    expect(post).toHaveBeenLastCalledWith(
      { type: 'patch:artifact-find', query: 'bus', backwards: false },
      '*',
    );
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(post).toHaveBeenLastCalledWith(
      { type: 'patch:artifact-find', query: 'bus', backwards: true },
      '*',
    );
  });

  it('opens on ⌘F from the pane, says when nothing matches, and clears on Esc', async () => {
    const { post, frame } = await openFind();
    fireEvent.keyDown(screen.getByTestId('artifact-pane'), { key: 'f', metaKey: true });
    fireEvent.change(screen.getByTestId('artifact-find-input'), { target: { value: 'zzz' } });
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frame.contentWindow as Window,
          data: { type: 'patch:artifact-find-result', found: false },
        }),
      );
    });
    expect(screen.getByTestId('artifact-find-none')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('artifact-find-input'), { key: 'Escape' });
    expect(screen.queryByTestId('artifact-find')).toBeNull();
    expect(post).toHaveBeenLastCalledWith({ type: 'patch:artifact-find', query: '' }, '*');
  });
});
