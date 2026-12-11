// spec/14 § Artifacts — an artifact tab holds only the chat and artifact ids; the
// server says where the page is served.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { JSX } from 'react';
import { api } from '../api/rest.js';
import { artifactRef } from '../lib/artifactRef.js';
import { ArtifactPane } from '../components/ArtifactPane.js';
import * as newWindow from '../lib/newWindow.js';
import { useChatStore } from '../stores/chatStore.js';
import { useArtifactNavStore } from '../stores/artifactNavStore.js';
import { refreshArtifact } from '../lib/artifactRefresh.js';
import type { WireEvent } from '@patch/wire';

const chatId = 'chat_a';
const url = `/api/chats/${chatId}/artifact/abc?sig=s`;

function render(node: JSX.Element): ReturnType<typeof rtlRender> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const pane = <ArtifactPane chatId={chatId} artifactId="abc" />;

describe('artifactRef', () => {
  it('names the artifact, or the Pad page for a Pad card', () => {
    expect(artifactRef(url, chatId)).toEqual({ kind: 'artifact', chatId, artifactId: 'abc' });
    expect(artifactRef('/pads/p1', chatId)).toEqual({ kind: 'pad', padId: 'p1' });
  });

  it('refuses a URL that is not an artifact', () => {
    expect(() => artifactRef('/somewhere/else', chatId)).toThrow(/Not an artifact URL/);
  });
});

describe('ArtifactPane', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getChatArtifact').mockImplementation(async (c, a) => ({
      artifactId: a,
      title: 'Bus times',
      path: 'out/buses.html',
      url: `/api/chats/${c}/artifact/${a}?sig=s`,
    }));
    useChatStore.getState()._reset();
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

  it('shows title and file, and loads the signed artifact URL in a sandboxed frame', async () => {
    render(pane);
    await screen.findByTestId('artifact-pane-frame');
    expect(screen.getByTestId('artifact-pane-address')).toHaveTextContent('Bus times');
    expect(screen.getByTestId('artifact-pane-address')).toHaveTextContent('out/buses.html');
    const frame = screen.getByTestId('artifact-pane-frame') as HTMLIFrameElement;
    expect(frame.src).toContain(url);
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts');
    // A title attribute would pop a native tooltip while hovering the page itself.
    expect(frame.hasAttribute('title')).toBe(false);
    expect(frame.getAttribute('aria-label')).toBe('Bus times');
  });

  it('opens in the real browser', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(pane);
    await screen.findByTestId('artifact-pane-frame');
    fireEvent.click(screen.getByTestId('artifact-pane-external'));
    expect(String(open.mock.calls[0]![0])).toContain(url);
    open.mockRestore();
  });

  it('reloads itself when the same artifact is republished, not another', async () => {
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const set = vi.fn();
    Object.defineProperty(frame, 'src', { configurable: true, get: () => 'x', set });
    act(() => refreshArtifact(`/api/chats/${chatId}/artifact/other?sig=s`));
    expect(set).not.toHaveBeenCalled();
    act(() => refreshArtifact(url));
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('reports what the page can do for the top bar, and asks the page to move', async () => {
    render(pane);
    const frame = (await screen.findByTestId('artifact-pane-frame')) as HTMLIFrameElement;
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', {
      configurable: true,
      value: { postMessage: post },
    });
    expect(useArtifactNavStore.getState().byArtifact['abc']).toBeUndefined();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frame.contentWindow as Window,
          data: { type: 'patch:artifact-nav', canGoBack: true, canGoForward: false },
        }),
      );
    });
    const nav = useArtifactNavStore.getState().byArtifact['abc']!;
    expect(nav.canGoBack).toBe(true);
    expect(nav.canGoForward).toBe(false);
    nav.go('back');
    expect(post).toHaveBeenCalledWith({ type: 'patch:artifact-go', dir: 'back' }, '*');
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
          data: { type: 'patch:artifact-scroll', x: 0, y: 420 },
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
    expect(post).toHaveBeenCalledWith({ type: 'patch:artifact-restore-scroll', x: 0, y: 420 }, '*');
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
