// app/chats/[chatId].tsx + src/components/chat/status/useAboutItems.ts +
// src/components/ArtifactViewer.tsx — mobile parity for artifacts (spec/15 §
// Artifacts): a `chat.artifact` event becomes its own transcript card (title +
// source filename, nothing else), tapping it opens the artifact full-screen in
// an in-app WebView with an Open in browser action, republishing the same
// `artifactId` updates the existing card/row in place, and the status sheet
// lists every published artifact newest first.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderRN,
  actSync,
  actAsync,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  textOf,
  flush,
} from './testUtils/render';
import { serveLinks } from './testUtils/mediaLinks';
import { PAGE_ASKS_READ_MS, PAGE_QUIET_MS, useChatStore, usePresenceStore } from '@patch/client';
import { __injected, __resetWebView } from './stubs/webview';
import {
  __getLinkingOpenedUrls,
  __resetLinkingOpenedUrls,
  __backListenerCount,
  __pressBack,
  __setScrollContent,
} from './stubs/react-native';
import { TEST_SERVER_URL as DEFAULT_SERVER_URL } from './stubs/mmkv';
import { ArtifactViewerHost, __resetArtifactViewer } from '../src/components/ArtifactViewer';
import { useArtifactViewerStore } from '../src/stores/artifactViewerStore';
import { routerMock, __setLocalSearchParams } from './stubs/expo-router';
import { setRoute } from '../src/config';
import { __resetServedFiles } from '../src/lib/servedFile';
import { __lastCopied, __resetClipboard } from './stubs/expo-clipboard';

vi.mock('../src/api/rest', () => ({
  api: {
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    getArtifactShare: vi.fn(async () => ({ url: null })),
    setArtifactShare: vi.fn(async (_c: string, _a: string, shared: boolean) => ({
      url: shared ? '/api/chats/c1/artifact/a1?share=abc' : null,
    })),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;
/** The chat with the viewer the root layout draws over every screen. */
const Chat = (): React.ReactElement => (
  <>
    <ChatDetailScreen />
    <ArtifactViewerHost />
  </>
);

const artifactEvent = (artifactId: string, title: string, seq: number, chatId = 'c1') => ({
  type: 'chat.artifact' as const,
  chatId,
  artifactId,
  title,
  url: `/api/chats/${chatId}/artifact/${artifactId}`,
  path: `out/${artifactId}.html`,
  updatedAt: 1_700_000_000_000,
  seq,
});

/** Every page comes through the tunnel's fetch, as its text. */
function onRelay(html = '<p>page</p>'): void {
  setRoute({ kind: 'relay', relay: { url: 'wss://relay.test', channel: 'c', serverKey: 'k' } });
  serveLinks(async () => new Response(html, { headers: { 'content-type': 'text/html' } }));
}

/** What the loaded pages show, once each has come through the tunnel. */
async function shownPages(r: ReturnType<typeof renderRN>): Promise<unknown[]> {
  for (let i = 0; i < 10; i++) await flush();
  return findAllHost(r.root, byTestId('artifact-viewer-webview')).map((p) => p.props.source);
}

afterEach(() => {
  __resetServedFiles();
  setRoute({ kind: 'direct', url: DEFAULT_SERVER_URL });
});

beforeEach(async () => {
  vi.clearAllMocks();
  __resetArtifactViewer();
  __resetLinkingOpenedUrls();
  serveLinks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'My Chat',
      folder: '~/project',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('Artifact card', () => {
  it('renders the artifact title and its source filename, nothing else carried', () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    const card = findHost(r.root, byTestId('artifact-card'));
    expect(hasText(card, 'Bristol bus times')).toBe(true);
    expect(hasText(card, 'out/a1.html')).toBe(true);
  });

  it('lays out as content-sized: a rounded group around one row, no fixed height, a non-pill radius', () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    const flat = (s: unknown): Record<string, unknown> => Object.assign({}, ...[s].flat(9));
    const cell = flat(findHost(r.root, byTestId('artifact-card-cell')).props.style);
    expect(cell.height).toBeUndefined();
    expect(cell.borderRadius).toBeLessThan(999);
  });

  it('tapping the card opens the artifact full-screen with an Open in browser action', async () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    expect(queryHost(r.root, byTestId('artifact-viewer'))).toBeNull();

    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();

    expect(hasText(findHost(r.root, byTestId('artifact-viewer-title')), 'Bristol bus times')).toBe(
      true,
    );
    const webview = findHost(r.root, byTestId('artifact-viewer-webview'));
    expect(webview.props.source.uri).toBe(
      `${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1?link=write`,
    );

    actSync(() => findHost(r.root, byTestId('artifact-viewer-open-browser')).props.onPress());
    await flush();
    expect(__getLinkingOpenedUrls()).toEqual([
      `${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1?link=write`,
    ]);
  });

  const act = (r: ReturnType<typeof renderRN>, action: { id: string; text: string }): void =>
    actSync(() =>
      findHost(r.root, byTestId('artifact-viewer-webview')).props.onMessage({
        nativeEvent: { data: JSON.stringify({ type: 'patch:artifact-action', ...action }) },
      }),
    );

  it('what an agent’s page sends goes by itself, under one line that shows it', async () => {
    const sent = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }),
    );
    serveLinks((url, init) =>
      url.endsWith('/auto') ? sent(url, init) : Promise.reject(new Error(`unexpected ${url}`)),
    );
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Dinner', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    act(r, { id: 'x1', text: 'Step done' });
    const line = () => findHost(r.root, byTestId('page-sends'));
    expect(hasText(line(), '1 change waiting')).toBe(true);
    await actAsync(() => new Promise((done) => setTimeout(done, PAGE_QUIET_MS + 50)));
    await flush();
    expect(JSON.parse(sent.mock.calls[0]![1]!.body as string)).toEqual({
      id: 'x1',
      text: 'Step done',
    });
    expect(hasText(line(), '1 change sent')).toBe(true);
    expect(hasText(line(), 'Step done')).toBe(false);
    actSync(() => findHost(r.root, byTestId('page-sends-line')).props.onPress());
    expect(hasText(line(), 'Step done')).toBe(true);
    actSync(() => findHost(r.root, byTestId('page-sends-stop')).props.onPress());
    await flush();
    expect(JSON.parse(sent.mock.calls[1]![1]!.body as string)).toEqual({ on: false });
    expect(queryHost(r.root, byTestId('page-sends'))).toBeNull();
  });

  it("what the page asks to send goes only when Send is pressed on the app's own control", async () => {
    const sent = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }),
    );
    serveLinks((url, init) =>
      url.endsWith('/action')
        ? sent(url, init)
        : url.endsWith('/auto')
          ? Promise.resolve(
              Response.json({ error: 'ask_first', why: 'off', version: 'v1' }, { status: 403 }),
            )
          : Promise.reject(new Error(`unexpected ${url}`)),
    );
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Dinner', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    const action = { id: 'x1', text: 'Step done' };
    __setScrollContent(400);
    act(r, action);
    await actAsync(() => new Promise((done) => setTimeout(done, PAGE_QUIET_MS + 50)));
    await flush();
    __setScrollContent(100);
    expect(hasText(findHost(r.root, byTestId('page-ask')), 'Step done')).toBe(true);
    await actAsync(() => new Promise((done) => setTimeout(done, PAGE_ASKS_READ_MS + 50)));
    // The box shows 160 of 400: Send waits for the rest to be scrolled to.
    const text = findHost(r.root, byTestId('page-ask-text')).props;
    const sendOff = () => findHost(r.root, byTestId('page-ask-send')).props.disabled;
    actSync(() => text.onLayout({ nativeEvent: { layout: { height: 160 } } }));
    expect(sendOff()).toBe(true);
    actSync(() => text.onScroll({ nativeEvent: { contentOffset: { y: 240 } } }));
    expect(sendOff()).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    actSync(() => findHost(r.root, byTestId('page-ask-send')).props.onPress());
    await flush();
    const [url, init] = sent.mock.calls[0]!;
    expect(url).toBe(`${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1/action`);
    expect(JSON.parse(init!.body as string)).toEqual(action);
    expect(queryHost(r.root, byTestId('page-ask'))).toBeNull();
    expect(__injected.at(-1)).toContain('"id":"x1","ok":true');
  });

  it('a published artifact opens in the browser at the address that needs sign-in', async () => {
    useChatStore.getState().applyEvent({
      ...artifactEvent('a1', 'Bristol bus times', 1),
      url: '/api/chats/c1/artifact/a1?sig=s',
      ref: { kind: 'artifact', chatId: 'c1', artifactId: 'a1' },
    });
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    const webview = findHost(r.root, byTestId('artifact-viewer-webview'));
    expect(webview.props.source.uri).toBe(
      `${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1?link=write`,
    );
    actSync(() => findHost(r.root, byTestId('artifact-viewer-open-browser')).props.onPress());
    expect(__getLinkingOpenedUrls()).toEqual([`${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1`]);
  });

  it('share: off by default; on shows a link to copy, off takes it away', async () => {
    __resetClipboard();
    const { api } = await import('../src/api/rest');
    useChatStore.getState().applyEvent({
      ...artifactEvent('a1', 'Bristol bus times', 1),
      ref: { kind: 'artifact', chatId: 'c1', artifactId: 'a1' },
    });
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    expect(queryHost(r.root, byTestId('artifact-share-panel'))).toBeNull();
    await actAsync(() => findHost(r.root, byTestId('artifact-viewer-share')).props.onPress());
    expect(findHost(r.root, byTestId('artifact-share-toggle')).props.value).toBe(false);
    expect(queryHost(r.root, byTestId('artifact-share-url'))).toBeNull();

    await actAsync(() =>
      findHost(r.root, byTestId('artifact-share-toggle')).props.onValueChange(true),
    );
    expect(api.setArtifactShare).toHaveBeenCalledWith('c1', 'a1', true);
    expect(textOf(findHost(r.root, byTestId('artifact-share-url')))).toBe(
      `${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1?share=abc`,
    );
    await actAsync(() => findHost(r.root, byTestId('artifact-share-copy')).props.onPress());
    expect(__lastCopied()).toBe(`${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1?share=abc`);
    expect(hasText(findHost(r.root, byTestId('artifact-share-copy')), 'Copied')).toBe(true);

    await actAsync(() =>
      findHost(r.root, byTestId('artifact-share-toggle')).props.onValueChange(false),
    );
    expect(queryHost(r.root, byTestId('artifact-share-url'))).toBeNull();
  });

  it('a served file that is not a published artifact offers no share', () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    expect(queryHost(r.root, byTestId('artifact-viewer-share'))).toBeNull();
  });

  it('shows a spinner while the page loads and an error if the load fails', async () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    const webview = findHost(r.root, byTestId('artifact-viewer-webview'));
    expect(webview.props.startInLoadingState).toBe(true);
    expect(queryHost(r.root, byTestId('artifact-viewer-error'))).toBeNull();

    actSync(() => webview.props.onError({ nativeEvent: { description: 'net::ERR_TIMED_OUT' } }));
    expect(hasText(findHost(r.root, byTestId('artifact-viewer-error')), 'net::ERR_TIMED_OUT')).toBe(
      true,
    );
    expect(queryHost(r.root, byTestId('artifact-viewer-webview'))).toBeNull();
  });

  it('a failed page has Retry that loads it again', async () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    actSync(() =>
      findHost(r.root, byTestId('artifact-viewer-webview')).props.onError({
        nativeEvent: { description: 'net::ERR_TIMED_OUT' },
      }),
    );
    actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
    await flush();
    expect(queryHost(r.root, byTestId('artifact-viewer-error'))).toBeNull();
    expect(queryHost(r.root, byTestId('artifact-viewer-webview'))).not.toBeNull();
  });

  it('an HTTP error status from the page is shown as an error', async () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    actSync(() =>
      findHost(r.root, byTestId('artifact-viewer-webview')).props.onHttpError({
        nativeEvent: { statusCode: 503 },
      }),
    );
    expect(hasText(findHost(r.root, byTestId('artifact-viewer-error')), 'HTTP 503')).toBe(true);
  });

  it('leaves a republished page to reload itself when it can hear from the server', async () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    const before = findHost(r.root, byTestId('artifact-viewer-webview'));
    actSync(() => useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 2)));
    await flush();
    expect(findHost(r.root, byTestId('artifact-viewer-webview'))).toBe(before);
  });

  it('through a relay, republishing the artifact on show loads it again; another artifact does not', async () => {
    onRelay('<p>first</p>');
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    expect(await shownPages(r)).toEqual([{ html: '<p>first</p>' }]);
    onRelay('<p>second</p>');
    actSync(() => useChatStore.getState().applyEvent(artifactEvent('a2', 'Other', 2)));
    expect(await shownPages(r)).toEqual([{ html: '<p>first</p>' }]);
    actSync(() => useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 3)));
    expect(await shownPages(r)).toEqual([{ html: '<p>second</p>' }]);
  });

  it('a page that loads again is told where it was scrolled to, and one never scrolled is not', async () => {
    useChatStore.getState().applyEvent(artifactEvent('scrolled', 'Dinner', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    await flush();
    const page = () => findHost(r.root, byTestId('artifact-viewer-webview')).props;
    __resetWebView();
    actSync(() => page().onLoad());
    expect(__injected).toEqual([]);
    const at = { '#steps': [0, 420] };
    const data = JSON.stringify({ type: 'patch:artifact-scroll', at });
    actSync(() => page().onMessage({ nativeEvent: { data } }));
    actSync(() => useChatStore.getState().applyEvent(artifactEvent('scrolled', 'Dinner', 2)));
    await flush();
    actSync(() => page().onLoad());
    expect(__injected).toEqual([
      `window.postMessage(${JSON.stringify({ type: 'patch:artifact-restore-scroll', at })},'*');true;`,
    ]);
  });

  it('a Pad card opens the Pad screen, from the card and from its row in the sheet, never the viewer', () => {
    useChatStore.getState().applyEvent({
      ...artifactEvent('pad-p1', 'Settings pad', 1),
      url: '/pads/p1',
    });
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('artifact-card')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/pads/p1');
    actSync(() => findHost(r.root, byTestId('status-chip-artifact')).props.onPress());
    actSync(() => findHost(r.root, byTestId('artifact-list-row')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledTimes(2);
    expect(queryHost(r.root, byTestId('artifact-viewer'))).toBeNull();
  });

  describe('kept loaded', () => {
    const pages = (r: ReturnType<typeof renderRN>) =>
      findAllHost(r.root, byTestId('artifact-viewer-webview'));
    const display = (r: ReturnType<typeof renderRN>): unknown =>
      Object.assign({}, ...[findHost(r.root, byTestId('artifact-viewer')).props.style].flat(9))
        .display;
    const openCard = async (r: ReturnType<typeof renderRN>, at: number): Promise<void> => {
      actSync(() => findAllHost(r.root, byTestId('artifact-card'))[at]!.props.onPress());
      await flush();
    };
    const show = (count: number): ReturnType<typeof renderRN> => {
      for (let i = 1; i <= count; i++)
        useChatStore.getState().applyEvent(artifactEvent(`a${i}`, `Plan ${i}`, i));
      return renderRN(<Chat />);
    };

    it('a closed page is hidden, not unloaded, and is the same page when opened again', async () => {
      const r = show(1);
      await openCard(r, 0);
      const page = pages(r)[0]!;
      expect(display(r)).toBe('flex');
      actSync(() => findHost(r.root, byTestId('artifact-viewer-close')).props.onPress());
      expect(display(r)).toBe('none');
      await openCard(r, 0);
      expect(display(r)).toBe('flex');
      expect(pages(r)).toEqual([page]);
    });

    it('back closes it, and once closed back is the screen\u2019s again', async () => {
      const r = show(1);
      const before = __backListenerCount();
      await openCard(r, 0);
      actSync(() => void __pressBack());
      expect(display(r)).toBe('none');
      expect(__backListenerCount()).toBe(before);
    });

    it('keeps the last three', async () => {
      const r = show(4);
      for (const at of [0, 1, 2, 3]) await openCard(r, at);
      expect(pages(r)).toHaveLength(3);
    });

    // On a direct route the page asks the server itself as it is shown again: packages/server/test/artifacts.test.ts.
    it('through a relay, one republished while hidden shows the new version when opened again', async () => {
      onRelay('<p>first</p>');
      const r = show(1);
      await openCard(r, 0);
      expect(await shownPages(r)).toEqual([{ html: '<p>first</p>' }]);
      actSync(() => findHost(r.root, byTestId('artifact-viewer-close')).props.onPress());
      onRelay('<p>second</p>');
      actSync(() => useChatStore.getState().applyEvent(artifactEvent('a1', 'Plan 1', 9)));
      await openCard(r, 0);
      expect(await shownPages(r)).toEqual([{ html: '<p>second</p>' }]);
    });

    it('one the system took back is let go while hidden, and loaded again on show', async () => {
      const r = show(1);
      await openCard(r, 0);
      const page = pages(r)[0]!;
      actSync(() => page.props.onRenderProcessGone());
      await flush();
      expect(pages(r)[0]).not.toBe(page);
      actSync(() => findHost(r.root, byTestId('artifact-viewer-close')).props.onPress());
      actSync(() => pages(r)[0]!.props.onRenderProcessGone());
      expect(useArtifactViewerStore.getState().pages).toEqual([]);
    });
  });

  it('republishing the same artifact updates the existing card instead of adding one', () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times v2', 9));
    const r = renderRN(<Chat />);
    const cards = findAllHost(r.root, byTestId('artifact-card'));
    expect(cards).toHaveLength(1);
    expect(hasText(cards[0]!, 'Bristol bus times v2')).toBe(true);
  });
});

describe('Artifact status', () => {
  const chipIds = (r: ReturnType<typeof renderRN>): unknown[] =>
    findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('status-chip-')).map(
      (i) => i.props.testID,
    );

  const rowTitles = (r: ReturnType<typeof renderRN>): string[] =>
    findAllHost(r.root, byTestId('artifact-list-row')).map((i) => i.props.accessibilityLabel);

  it('shows nothing for a chat that has published nothing', () => {
    const r = renderRN(<Chat />);
    expect(textOf(findHost(r.root, byTestId('status-strip')))).toBe('Goal');
  });

  it('is one count chip, however many artifacts; its sheet lists them newest first', () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    useChatStore.getState().applyEvent(artifactEvent('a2', 'Garden plan', 2));
    const r = renderRN(<Chat />);
    expect(chipIds(r)).toEqual(['status-chip-artifact']);
    expect(textOf(findHost(r.root, byTestId('status-chip-artifact')))).toBe('2');
    actSync(() => findHost(r.root, byTestId('status-chip-artifact')).props.onPress());
    expect(rowTitles(r)).toEqual(['Garden plan', 'Bristol bus times']);
  });

  it('a tap on a row in the sheet opens the artifact', async () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    const r = renderRN(<Chat />);
    actSync(() => findHost(r.root, byTestId('status-chip-artifact')).props.onPress());
    actSync(() => findHost(r.root, byTestId('artifact-list-row')).props.onPress());
    await flush();
    expect(queryHost(r.root, byTestId('status-sheet'))).toBeNull();
    expect(findHost(r.root, byTestId('artifact-viewer-webview')).props.source.uri).toBe(
      `${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a1?link=write`,
    );
  });

  it('republishing the same artifact updates it instead of adding one', () => {
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times', 1));
    useChatStore.getState().applyEvent(artifactEvent('a1', 'Bristol bus times v2', 9));
    const r = renderRN(<Chat />);
    expect(textOf(findHost(r.root, byTestId('status-chip-artifact')))).toBe('1');
    actSync(() => findHost(r.root, byTestId('status-chip-artifact')).props.onPress());
    expect(rowTitles(r)).toEqual(['Bristol bus times v2']);
  });

  it('lists two hundred a page at a time, searchable, and opens the one tapped', async () => {
    for (let i = 1; i <= 200; i++) {
      useChatStore
        .getState()
        .applyEvent(artifactEvent(`a${i}`, `Plan ${i}${i === 2 ? ' special' : ''}`, i));
    }
    const r = renderRN(<Chat />);
    expect(textOf(findHost(r.root, byTestId('status-chip-artifact')))).toBe('200');
    actSync(() => findHost(r.root, byTestId('status-chip-artifact')).props.onPress());
    const first = findAllHost(r.root, byTestId('artifact-list-row'));
    expect(first).toHaveLength(25);
    expect(hasText(first[0]!, 'Plan 200')).toBe(true);
    actSync(() => findHost(r.root, byTestId('artifact-list-search')).props.onChangeText('special'));
    const rows = findAllHost(r.root, byTestId('artifact-list-row'));
    expect(rows).toHaveLength(1);
    actSync(() => rows[0]!.props.onPress());
    await flush();
    expect(queryHost(r.root, byTestId('artifact-list'))).toBeNull();
    expect(findHost(r.root, byTestId('artifact-viewer-webview')).props.source.uri).toBe(
      `${DEFAULT_SERVER_URL}/api/chats/c1/artifact/a2?link=write`,
    );
  });
});
