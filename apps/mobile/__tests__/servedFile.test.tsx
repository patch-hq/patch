// Files the server serves, on a route through a relay (spec/10 § Relay): a phone
// that only reaches its server through the tunnel cannot hand an address to an
// Image, a WebView or the OS, so it fetches the file through the tunnel and shows
// the local copy. On a direct route nothing changes — the URL is the URL.

import React from 'react';
import {
  LOAD_WAITING_WORDS,
  SLOW_MS,
  clearMediaLinks,
  peekMediaLink,
  usePresenceStore,
} from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actAsync,
  actSync,
  byTestId,
  findAllHost,
  findHost,
  flush,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';
import { serveLinks } from './testUtils/mediaLinks';
import { TEST_SERVER_URL, __clearAllMmkv } from './stubs/mmkv';
import {
  __clearLastAlert,
  __getLastAlert,
  __getLinkingOpenedUrls,
  __resetLinkingOpenedUrls,
} from './stubs/react-native';
import { readAsStringAsync, writeAsStringAsync } from './stubs/expo-file-system';
import { setRoute } from '../src/config';
import {
  __resetServedFiles,
  isRelayed,
  localUriFor,
  servedUrl,
  useLocalUri,
} from '../src/lib/servedFile';
import { ServedImage } from '../src/components/chat/timeline/ServedImage';
import { ZoomableImage } from '../src/components/preview/ZoomableImage';
import { clearCredential } from '../src/lib/credential';
import { useUiStore } from '../src/stores/uiStore';
import {
  ArtifactViewerHost,
  __resetArtifactViewer,
  openArtifactViewer,
  openServed,
} from '../src/components/ArtifactViewer';

const RELAY = {
  kind: 'relay' as const,
  relay: { url: 'wss://relay.example.com', channel: 'c', serverKey: 'k' },
};
const URL_ON_RELAY = 'https://relay.patch.invalid/api/chats/c1/artifact/a1';

let fetchMock: ReturnType<typeof vi.fn>;
const realFetch = globalThis.fetch;

beforeEach(() => {
  __clearAllMmkv();
  __resetServedFiles();
  __resetArtifactViewer();
  __resetLinkingOpenedUrls();
  fetchMock = vi.fn(async () => new Response(new Uint8Array([104, 105, 33])));
  globalThis.fetch = fetchMock as never;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('localUriFor', () => {
  it('is the server URL itself on a direct route', async () => {
    expect(isRelayed()).toBe(false);
    expect(await localUriFor('https://patch.test/x.png')).toBe('https://patch.test/x.png');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches through the tunnel once and keeps a local copy on a relayed route', async () => {
    setRoute(RELAY);
    expect(isRelayed()).toBe(true);
    const path = await localUriFor(URL_ON_RELAY);
    expect(path).toMatch(/^file:\/\/\/cache\/served-[a-z0-9]+-a1$/);
    expect(await readAsStringAsync(path)).toBe('aGkh'); // "hi!" as base64
    expect(await localUriFor(URL_ON_RELAY)).toBe(path);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('pads the base64 the file system needs', async () => {
    setRoute(RELAY);
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    expect(await readAsStringAsync(await localUriFor(`${URL_ON_RELAY}?v=1`))).toBe('AQI=');
  });

  it('says what the server said when it refuses, and tries again next time', async () => {
    setRoute(RELAY);
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 404 }));
    await expect(localUriFor(URL_ON_RELAY)).rejects.toThrow(/HTTP 404/);
    expect(await localUriFor(URL_ON_RELAY)).toMatch(/^file:/);
  });
});

function Probe({ url }: { url: string | null }): React.ReactElement {
  const { uri, error } = useLocalUri(url);
  return React.createElement('Text', { testID: 'probe' }, `${uri ?? '-'}|${error ?? '-'}`);
}

describe('useLocalUri', () => {
  it('is the URL straight away on a direct route', () => {
    const r = renderRN(<Probe url="https://patch.test/a" />);
    expect(textOf(findHost(r.root, byTestId('probe')))).toBe('https://patch.test/a|-');
  });

  it('is nothing for no url', () => {
    setRoute(RELAY);
    const r = renderRN(<Probe url={null} />);
    expect(textOf(findHost(r.root, byTestId('probe')))).toBe('-|-');
  });

  it('is empty until the copy arrives on a relayed route, then the local file', async () => {
    setRoute(RELAY);
    const r = renderRN(<Probe url={URL_ON_RELAY} />);
    expect(textOf(findHost(r.root, byTestId('probe')))).toBe('-|-');
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('probe')))).toMatch(/^file:\/\/\/cache\/served-.*\|-$/);
  });

  it('carries the failure when the file cannot be fetched', async () => {
    setRoute(RELAY);
    fetchMock.mockResolvedValue(new Response('no', { status: 500 }));
    const r = renderRN(<Probe url={URL_ON_RELAY} />);
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('probe')))).toMatch(/-\|.*HTTP 500/);
  });
});

describe('the artifact viewer', () => {
  it('opens the server URL in the WebView and offers the browser, on a direct route', () => {
    const r = renderRN(<ArtifactViewerHost chatId="c1" />);
    return actAsync(async () => openArtifactViewer('https://patch.test/a', 'A')).then(() => {
      expect(findHost(r.root, byTestId('artifact-viewer-webview')).props.source.uri).toBe(
        'https://patch.test/a',
      );
      expect(findHost(r.root, byTestId('artifact-viewer-open-browser'))).toBeTruthy();
    });
  });

  /** The WebView showing what the server answers with on a relayed route. */
  async function relayed(type: string, body: string, page: boolean) {
    setRoute(RELAY);
    fetchMock.mockResolvedValue(new Response(body, { headers: { 'content-type': type } }));
    const r = renderRN(<ArtifactViewerHost chatId="c1" />);
    await actAsync(async () => openArtifactViewer(URL_ON_RELAY, 'Bus times', undefined, page));
    await actAsync(flush);
    expect(queryHost(r.root, byTestId('artifact-viewer-open-browser'))).toBeNull();
    return findHost(r.root, byTestId('artifact-viewer-webview')).props;
  }

  it.each([true, false])(
    'gives a relayed HTML page no file address and no file access (page: %s)',
    async (page) => {
      const html = '<script>localStorage.getItem("another page’s")</script>';
      const view = await relayed('text/html; charset=utf-8', html, page);
      expect(view.source).toEqual({ html });
      expect(view.allowFileAccess).toBe(false);
    },
  );

  it('runs no script in any other relayed file, which is shown from its local copy', async () => {
    const view = await relayed('image/svg+xml', '<svg><script/></svg>', false);
    expect(view.source.uri).toMatch(/^file:\/\/\/cache\/served-/);
    expect(view.javaScriptEnabled).toBe(false);
  });

  it('opens nothing outside for the page until the person has seen the address and said yes', async () => {
    __clearLastAlert();
    const r = renderRN(<ArtifactViewerHost chatId="c1" />);
    await actAsync(async () => openArtifactViewer('https://patch.test/a', 'A'));
    const view = findHost(r.root, byTestId('artifact-viewer-webview')).props;
    // Whatever this list left out, the WebView library would open unasked.
    expect(view.originWhitelist).toEqual(['*']);
    const loads = (url: string, isTopFrame?: boolean) =>
      view.onShouldStartLoadWithRequest({ url, isTopFrame });
    expect(loads('https://patch.test/b')).toBe(true);
    expect(loads('https://maps.example/embed', false)).toBe(true);
    expect(loads('tel:+441234567890')).toBe(false);
    expect(__getLastAlert()).toBeNull();
    expect(loads('https://patch.test.evil.example/')).toBe(false);
    expect(__getLastAlert()).toMatchObject({ message: 'https://patch.test.evil.example/' });
    expect(__getLinkingOpenedUrls()).toEqual([]);
  });

  it('says so when the file cannot be fetched', async () => {
    setRoute(RELAY);
    fetchMock.mockResolvedValue(new Response('gone', { status: 410 }));
    const r = renderRN(<ArtifactViewerHost chatId="c1" />);
    await actAsync(async () => openArtifactViewer(URL_ON_RELAY, 'Bus times'));
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('artifact-viewer-error')))).toMatch(/HTTP 410/);
  });
});

describe('a server path', () => {
  const PATH = '/api/chats/c1/attachment/a1';
  const bytes = async (): Promise<Response> => new Response(new Uint8Array([104, 105, 33]));

  it('is shown with a read link on a direct route', async () => {
    serveLinks();
    const r = renderRN(<Probe url={`${PATH}?w=300&sig=old`} />);
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('probe')))).toBe(
      `${TEST_SERVER_URL}${PATH}?link=read&w=300|-`,
    );
  });

  it('shows why when the server gives no link', async () => {
    serveLinks();
    const linked = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      Response.json({ error: 'revoked' }, { status: 403 }),
    ) as never;
    const r = renderRN(<Probe url={PATH} />);
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('probe')))).toMatch(/^-\|.*revoked/);
    globalThis.fetch = linked;
  });

  it('keeps its copy under a name without the link, and needs no link to reuse it', async () => {
    setRoute(RELAY);
    serveLinks(bytes);
    const path = await localUriFor(PATH);
    clearMediaLinks();
    globalThis.fetch = vi.fn(async () => {
      throw new Error('offline');
    }) as never;
    expect(await localUriFor(PATH)).toBe(path);
    __resetServedFiles();
    serveLinks(bytes);
    expect(await localUriFor(`${PATH}?sig=old`)).toBe(path);
  });
});

describe('a server file that cannot be linked', () => {
  const PATH = '/api/chats/c1/attachment/a1';
  const refuse = (): void => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({ error: 'no_such_file' }, { status: 404 }),
    ) as never;
  };

  it('says so where the image would be, and in the image viewer', async () => {
    refuse();
    const r = renderRN(
      <>
        <ServedImage url={PATH} />
        <ServedImage url={PATH} name="x.svg" />
        <ZoomableImage url={PATH} name="x.png" onSwipe={() => {}} />
      </>,
    );
    await actAsync(flush);
    const failed = findAllHost(r.root, byTestId('image-failed')).map(textOf);
    expect(failed).toHaveLength(3);
    for (const said of failed) expect(said).toContain('Could not load this image');
  });

  it('says so instead of handing the OS an address that will not open', async () => {
    refuse();
    useUiStore.setState({ errors: [] });
    openServed(PATH, 'f.pdf');
    await actAsync(flush);
    expect(__getLinkingOpenedUrls()).toEqual([]);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it('forgets its links when the credential is dropped', async () => {
    serveLinks();
    await servedUrl(PATH);
    expect(peekMediaLink(PATH)).not.toBeNull();
    clearCredential();
    expect(peekMediaLink(PATH)).toBeNull();
  });
});

describe('an image on its way', () => {
  const PATH = '/api/chats/c1/artifact/a1';
  const image = (r: ReturnType<typeof renderRN>) => findHost(r.root, (n) => n.type === 'Image');
  const shows = (r: ReturnType<typeof renderRN>, state: string): boolean =>
    queryHost(r.root, byTestId(`image-${state}`)) !== null;
  const layOut = (r: ReturnType<typeof renderRN>, width: number, height: number): void =>
    actSync(() =>
      findHost(r.root, byTestId('served-image')).props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width, height } },
      }),
    );

  beforeEach(() => {
    serveLinks();
    usePresenceStore.getState().setConnection('connected');
  });
  afterEach(() => vi.useRealTimers());

  it('is a spinner until the picture is drawn', async () => {
    const r = renderRN(<ServedImage url={PATH} />);
    expect(shows(r, 'loading')).toBe(true);
    await actAsync(flush);
    expect(shows(r, 'loading')).toBe(true);
    actSync(() => image(r).props.onLoad());
    expect(shows(r, 'loading')).toBe(false);
  });

  it('is asked for at the width it is drawn, and in full in the viewer', async () => {
    const r = renderRN(<ServedImage url={PATH} />);
    layOut(r, 351, 468);
    await actAsync(flush);
    expect(image(r).props.source.uri).toBe(`${TEST_SERVER_URL}${PATH}?link=read&w=720`);

    const viewer = renderRN(<ZoomableImage url={PATH} name="x.png" onSwipe={() => {}} />);
    await actAsync(flush);
    expect(image(viewer).props.source.uri).toBe(`${TEST_SERVER_URL}${PATH}?link=read`);
  });

  it('says so when it cannot be drawn, and Retry loads it again', async () => {
    const r = renderRN(<ServedImage url={PATH} />);
    await actAsync(flush);
    actSync(() => image(r).props.onError());
    expect(textOf(findHost(r.root, byTestId('image-failed')))).toBe(
      'Could not load this imageRetry',
    );
    actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
    expect(shows(r, 'loading')).toBe(true);
    await actAsync(flush);
    actSync(() => image(r).props.onLoad());
    expect(shows(r, 'loading')).toBe(false);
  });

  it('fetches a relayed image again on Retry', async () => {
    setRoute(RELAY);
    const fetched = vi.fn(async () => new Response(new Uint8Array([1])));
    serveLinks(fetched);
    const r = renderRN(<ServedImage url={PATH} />);
    await actAsync(flush);
    actSync(() => image(r).props.onError());
    actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
    await actAsync(flush);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('offers Retry once it has taken a while', () => {
    vi.useFakeTimers();
    const r = renderRN(<ServedImage url={PATH} />);
    actSync(() => vi.advanceTimersByTime(SLOW_MS + 1000));
    expect(textOf(findHost(r.root, byTestId('image-slow')))).toBe('Still loadingRetry');
  });

  it('waits for the link, and asks again by itself when it is back', async () => {
    const r = renderRN(<ServedImage url={PATH} />);
    await actAsync(flush);
    actSync(() => usePresenceStore.getState().setConnection('offline'));
    actSync(() => image(r).props.onError());
    expect(textOf(findHost(r.root, byTestId('image-waiting')))).toBe(LOAD_WAITING_WORDS);
    actSync(() => usePresenceStore.getState().setConnection('connected'));
    expect(shows(r, 'loading')).toBe(true);
  });

  it('keeps a picture already drawn when the link drops', async () => {
    const r = renderRN(<ServedImage url={PATH} />);
    await actAsync(flush);
    actSync(() => image(r).props.onLoad());
    actSync(() => usePresenceStore.getState().setConnection('offline'));
    expect(shows(r, 'waiting')).toBe(false);
  });

  it('has only an icon to retry with where there is no room for words', async () => {
    const r = renderRN(<ServedImage url={PATH} />);
    layOut(r, 140, 140);
    await actAsync(flush);
    actSync(() => image(r).props.onError());
    expect(textOf(findHost(r.root, byTestId('image-failed')))).toBe('');
    actSync(() => findHost(r.root, byTestId('image-retry')).props.onPress());
    expect(shows(r, 'loading')).toBe(true);
  });
});

describe('an SVG, which a native image view cannot draw', () => {
  const PATH = '/api/chats/c1/attachment/a1';
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 4"/>';
  const EMBEDDED = `data:image/svg+xml;base64,${btoa(SVG)}`;

  it.each([
    ['a direct', false],
    ['a relayed', true],
  ])('is drawn by a WebView that runs no script, on %s route', async (_, relay) => {
    if (relay) setRoute(RELAY);
    serveLinks(async () => new Response(SVG));
    const r = renderRN(
      <>
        <ServedImage url={PATH} name="Plan.SVG" />
        <ZoomableImage url={PATH} name="plan.svg" onSwipe={() => {}} />
      </>,
    );
    await actAsync(flush);
    const drawn = findAllHost(r.root, byTestId('served-svg'));
    expect(drawn).toHaveLength(2);
    for (const { props } of drawn) {
      expect(props.source.html).toContain(EMBEDDED);
      expect(props.javaScriptEnabled).toBe(false);
    }
  });

  it('is drawn from the phone’s own copy before it is sent', async () => {
    await writeAsStringAsync('file:///cache/plan.svg', btoa(SVG));
    const r = renderRN(<ServedImage url="file:///cache/plan.svg" name="plan.svg" />);
    await actAsync(flush);
    expect(findHost(r.root, byTestId('served-svg')).props.source.html).toContain(EMBEDDED);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves every other image to the native view', async () => {
    serveLinks();
    const r = renderRN(<ServedImage url={PATH} name="photo.png" />);
    await actAsync(flush);
    expect(queryHost(r.root, byTestId('served-svg'))).toBeNull();
  });
});

describe('a linked page', () => {
  const PATH = '/api/chats/c1/artifact/a1';

  it('loads and opens in the browser with its state link, or a read link for a file', async () => {
    serveLinks();
    const r = renderRN(<ArtifactViewerHost chatId="c1" />);
    const shown = (): string =>
      findHost(r.root, byTestId('artifact-viewer-webview')).props.source.uri;
    const browse = async (): Promise<void> => {
      actSync(() => findHost(r.root, byTestId('artifact-viewer-open-browser')).props.onPress());
      await actAsync(flush);
    };

    await actAsync(async () => openArtifactViewer(PATH, 'Page'));
    await actAsync(flush);
    expect(shown()).toBe(`${TEST_SERVER_URL}${PATH}?link=write`);
    await browse();

    await actAsync(async () => openArtifactViewer(PATH, 'Doc', undefined, false));
    await actAsync(flush);
    expect(shown()).toBe(`${TEST_SERVER_URL}${PATH}?link=read`);
    await browse();

    expect(__getLinkingOpenedUrls()).toEqual([
      `${TEST_SERVER_URL}${PATH}?link=write`,
      `${TEST_SERVER_URL}${PATH}?link=read`,
    ]);
  });
});

describe('openServed', () => {
  it('hands a direct URL to the OS', async () => {
    openServed('https://patch.test/f.pdf', 'f');
    await actAsync(flush);
    expect(__getLinkingOpenedUrls()).toEqual(['https://patch.test/f.pdf']);
  });

  it('opens the in-app viewer instead on a relayed route', async () => {
    setRoute(RELAY);
    const r = renderRN(<ArtifactViewerHost chatId="c1" />);
    await actAsync(async () => openServed(URL_ON_RELAY, 'f.pdf'));
    expect(findHost(r.root, byTestId('artifact-viewer-title'))).toBeTruthy();
    expect(__getLinkingOpenedUrls()).toEqual([]);
  });
});
