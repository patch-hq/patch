// Pads on the phone (spec/14 § Pads): the list, the Pad screen with its editor
// WebView, and a Pad card opening the Pad instead of the artifact viewer.

import type { PadView } from '@patch/wire';
import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  hasText,
  actAsync,
  flush,
} from './testUtils/render';
import PadsScreen, { PADS_POLL_MS } from '../app/pads/index';
import PadScreen from '../app/pads/[padId]';
import { api } from '../src/api/rest';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { setRoute } from '../src/config';
import { clearDeviceCopies, outbox, useChatStore, usePresenceStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __getOpenedUrls, __resetOpenedUrls } from './stubs/expo-linking';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { __clearAllMmkv, TEST_SERVER_URL } from './stubs/mmkv';
import { __injected, __resetWebView } from './stubs/webview';
import { toastText } from './helpers/errorTitle';
import { hasOpenedPad, markPadOpened } from '../src/lib/padOpened';

vi.mock('../src/api/rest', () => ({ api: { deletePad: vi.fn(), sendPad: vi.fn() } }));
const padApi = { listPads: vi.fn(), getPad: vi.fn(), patchPad: vi.fn() };

const pad = (over: Partial<PadView> = {}): PadView => ({
  id: 'p1',
  name: 'Home screen',
  app: 'Patch',
  chatId: 'c1',
  device: 'phone',
  createdAt: 1,
  updatedAt: Date.now() - 60_000,
  pending: 2,
  working: false,
  screens: [],
  screensError: null,
  frameUrl: '/api/padx/p1/sig/',
  ...over,
});

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const mount = async (el: React.ReactElement): Promise<R> => {
  const r = renderRN(el);
  mounted.push(r);
  await flush();
  return r;
};
const get = (r: R, id: string) => findHost(r.root, byTestId(id));
const press = async (r: R, id: string) => {
  await actAsync(() => {
    get(r, id).props['onPress']();
  });
  await flush();
};

beforeEach(() => {
  __clearAllMmkv();
  __resetRouterMock();
  __clearLastAlert();
  __resetWebView();
  __setLocalSearchParams({ padId: 'p1' });
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Design chat',
      folder: '~/p',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  useUiStore.setState({ errors: [] });
  clearDeviceCopies();
  resetOutbox();
  mockClientApi(padApi);
  padApi.listPads.mockReset().mockResolvedValue({ pads: [pad()] });
  padApi.getPad.mockReset().mockResolvedValue(pad());
  padApi.patchPad.mockReset().mockResolvedValue(pad({ name: 'Renamed' }));
  vi.mocked(api.deletePad).mockReset().mockResolvedValue(null);
  vi.mocked(api.sendPad).mockReset().mockResolvedValue({});
});
afterEach(() => {
  vi.useRealTimers();
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted
    }
  }
});

describe('Pads list', () => {
  it('groups pads by app with chat name and badge, and a row opens the Pad', async () => {
    padApi.listPads.mockResolvedValue({
      pads: [pad(), pad({ id: 'p2', name: 'Blank', app: null, pending: 0, working: true })],
    });
    const r = await mount(<PadsScreen />);
    expect(hasText(get(r, 'pads-group-Patch'), 'Home screen')).toBe(true);
    expect(hasText(get(r, 'pads-group-Patch'), 'Design chat')).toBe(true);
    expect(hasText(get(r, 'pad-badge-p1'), '2 changes')).toBe(true);
    expect(hasText(get(r, 'pad-badge-p2'), 'Working')).toBe(true);
    expect(get(r, 'pads-group-No app')).toBeTruthy();
    await press(r, 'pad-row-p1');
    expect(routerMock.push).toHaveBeenCalledWith('/pads/p1');
  });

  it('search narrows the list; no match says so', async () => {
    const r = await mount(<PadsScreen />);
    await actAsync(() => get(r, 'pads-search').props['onChangeText']('nothing'));
    expect(hasText(get(r, 'pads-empty'), 'No pads match.')).toBe(true);
  });

  it('says there are none, and hides search', async () => {
    padApi.listPads.mockResolvedValue({ pads: [] });
    const r = await mount(<PadsScreen />);
    expect(hasText(get(r, 'pads-empty'), 'No pads yet')).toBe(true);
    expect(queryHost(r.root, byTestId('pads-search'))).toBeNull();
  });

  it('a refused load is said in place, and the next poll recovers', async () => {
    padApi.listPads.mockRejectedValueOnce(new Error('refused'));
    vi.useFakeTimers();
    const r = renderRN(<PadsScreen />);
    mounted.push(r);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(hasText(get(r, 'not-loaded'), 'Failed to load pads: refused')).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PADS_POLL_MS + 1);
    });
    expect(queryHost(r.root, byTestId('not-loaded'))).toBeNull();
    expect(get(r, 'pad-row-p1')).toBeTruthy();
  });

  it('polls, and back goes to the previous screen', async () => {
    vi.useFakeTimers();
    const r = renderRN(<PadsScreen />);
    mounted.push(r);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PADS_POLL_MS * 2 + 1);
    });
    expect(padApi.listPads).toHaveBeenCalledTimes(3);
    act(() => get(r, 'pads-back').props['onPress']());
    expect(routerMock.back).toHaveBeenCalled();
  });
});

describe('Pad screen', () => {
  it('loads the editor from the signed frame url under the server origin', async () => {
    const r = await mount(<PadScreen />);
    expect(padApi.getPad).toHaveBeenCalledWith('p1');
    expect(get(r, 'pad-webview').props['source'].uri).toBe(`${TEST_SERVER_URL}/api/padx/p1/sig/`);
    expect(hasText(get(r, 'pad-screen'), 'Design chat')).toBe(true);
    expect(hasText(get(r, 'pad-screen'), '2 changes')).toBe(true);
    await act(async () => get(r, 'pad-webview').props['onLoad']());
    expect(hasOpenedPad('p1')).toBe(true);
  });

  it('loads nothing but the Pad pages of the server', async () => {
    const wv = get(await mount(<PadScreen />), 'pad-webview');
    const loads = (url: string) => wv.props['onShouldStartLoadWithRequest']({ url });
    expect(loads(`${TEST_SERVER_URL}/api/padx/p1/other/`)).toBe(true);
    expect(loads(`${TEST_SERVER_URL}/api/padx/p1/read/f/index.html`)).toBe(true);
    expect(loads(`${TEST_SERVER_URL}/api/chats/c1/artifact/a1`)).toBe(false);
    expect(loads('https://evil.example/api/padx/p1/sig/')).toBe(false);
  });

  it('gives the bridge to this Pad’s editor alone, whatever page came to be on top', async () => {
    const wv = get(await mount(<PadScreen />), 'pad-webview');
    const listens = (href: string): boolean => {
      const addEventListener = vi.fn();
      new Function('window', 'location', wv.props['injectedJavaScriptBeforeContentLoaded'])(
        { addEventListener },
        { href },
      );
      return addEventListener.mock.calls.length > 0;
    };
    expect(listens(`${TEST_SERVER_URL}/api/padx/p1/sig/`)).toBe(true);
    expect(listens(`${TEST_SERVER_URL}/api/padx/p1/renewed/#s2`)).toBe(true);
    expect(listens(`${TEST_SERVER_URL}/api/padx/p1/sig/f/index.html`)).toBe(false);
    expect(listens(`${TEST_SERVER_URL}/api/padx/p2/sig/`)).toBe(false);
    expect(listens(`${TEST_SERVER_URL}/api/chats/c1/artifact/a1`)).toBe(false);
    expect(listens('https://evil.example/api/padx/p1/sig/')).toBe(false);
  });

  it('over a relay it says the editor needs a direct connection, with no frame', async () => {
    setRoute({ kind: 'relay', relay: { url: 'wss://r.example', channel: 'c', serverKey: 'k' } });
    const r = await mount(<PadScreen />);
    expect(get(r, 'pad-relayed')).toBeTruthy();
    expect(queryHost(r.root, byTestId('pad-webview'))).toBeNull();
  });

  it('shows the screens error instead of a frame', async () => {
    padApi.getPad.mockResolvedValue(pad({ screensError: 'bad manifest' }));
    const r = await mount(<PadScreen />);
    expect(hasText(get(r, 'pad-screens-error'), 'bad manifest')).toBe(true);
    expect(queryHost(r.root, byTestId('pad-webview'))).toBeNull();
  });

  it('does not round the WebView (blank on Android) and says so when the editor fails to load', async () => {
    const r = await mount(<PadScreen />);
    const wv = get(r, 'pad-webview');
    expect(wv.props['style']).toEqual({ flex: 1 });
    await act(async () => {
      wv.props['onHttpError']({ nativeEvent: { statusCode: 404, url: 'u' } });
    });
    expect(hasText(get(r, 'pad-frame-error'), 'HTTP 404 from u')).toBe(true);
    expect(queryHost(r.root, byTestId('pad-webview'))).toBeNull();
  });

  it('says it opens when back online, without loading the page, for a Pad never opened on this device', async () => {
    usePresenceStore.setState({ connection: 'offline', hasInternet: false });
    const r = await mount(<PadScreen />);
    expect(queryHost(r.root, byTestId('pad-webview'))).toBeNull();
    expect(hasText(get(r, 'not-loaded'), "Opens when you're back online")).toBe(true);
    await act(async () => usePresenceStore.setState({ connection: 'connected' }));
    expect(get(r, 'pad-webview')).toBeTruthy();
  });

  it('tries to load, and does not claim offline, when the link is down but the device has internet', async () => {
    usePresenceStore.setState({ connection: 'offline', hasInternet: true });
    const r = await mount(<PadScreen />);
    expect(get(r, 'pad-webview')).toBeTruthy();
    expect(queryHost(r.root, byTestId('not-loaded'))).toBeNull();
  });

  it('has the Pad header with a back button while a Pad never loaded is waiting for the device to be online', async () => {
    usePresenceStore.setState({ connection: 'offline', hasInternet: false });
    padApi.getPad.mockReset().mockReturnValue(new Promise(() => {}));
    const r = await mount(<PadScreen />);
    expect(hasText(get(r, 'not-loaded'), "Opens when you're back online")).toBe(true);
    await press(r, 'pad-back');
  });

  it('says it opens when back online, not an error, when the page fails to load with the link down', async () => {
    markPadOpened('p1');
    usePresenceStore.setState({ connection: 'offline', hasInternet: false });
    const r = await mount(<PadScreen />);
    await act(async () => {
      get(r, 'pad-webview').props['onError']({
        nativeEvent: { description: 'net::ERR_CONNECTION_REFUSED' },
      });
    });
    expect(queryHost(r.root, byTestId('pad-frame-error'))).toBeNull();
    expect(hasText(get(r, 'not-loaded'), "Opens when you're back online")).toBe(true);
    await act(async () => usePresenceStore.setState({ connection: 'connected' }));
    expect(get(r, 'pad-webview')).toBeTruthy();
  });

  it('asks before it opens a link from a screen, and says so for one it cannot open', async () => {
    __resetOpenedUrls();
    __clearLastAlert();
    const r = await mount(<PadScreen />);
    const wv = get(r, 'pad-webview');
    await act(async () => {
      wv.props['onOpenWindow']({ nativeEvent: { targetUrl: 'https://example.com/ref' } });
    });
    expect(__getOpenedUrls()).toEqual([]);
    expect(__getLastAlert()).toMatchObject({ message: 'https://example.com/ref' });
    await act(async () => __getLastAlert()!.buttons!.at(-1)!.onPress!());
    expect(__getOpenedUrls()).toEqual(['https://example.com/ref']);
    await act(async () => {
      wv.props['onOpenWindow']({ nativeEvent: { targetUrl: 'file:///etc/passwd' } });
    });
    expect(__getOpenedUrls()).toHaveLength(1);
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('file:'))).toBe(true);
  });

  it('sends for the editor’s page, which alone holds the bridge key, and for nothing else in the WebView', async () => {
    const r = await mount(<PadScreen />);
    const wv = get(r, 'pad-webview');
    expect(wv.props['injectedJavaScriptBeforeContentLoadedForMainFrameOnly']).toBe(true);
    const bridge = wv.props['injectedJavaScriptBeforeContentLoaded'] as string;
    const key = JSON.parse(/var key=("[^"]+");/.exec(bridge)![1]!) as string;
    const message = { type: 'pad:send', id: 'p1', batch: 'abcdef012345' };
    const say = (said: object) =>
      actAsync(() => wv.props['onMessage']({ nativeEvent: { data: JSON.stringify(said) } }));

    await say({ message });
    await say({ key: 'guessed', message });
    expect(api.sendPad).not.toHaveBeenCalled();

    await say({ key, message });
    expect(vi.mocked(api.sendPad).mock.calls).toEqual([['p1', 'abcdef012345', undefined]]);
    const reply = JSON.stringify({ type: 'pad:sent', batch: 'abcdef012345', ok: true });
    await vi.waitFor(() => expect(__injected).toEqual([`window.postMessage(${reply},'*');true;`]));
  });

  it('says so when the Pad cannot be loaded', async () => {
    padApi.getPad.mockRejectedValue(new Error('gone'));
    const r = await mount(<PadScreen />);
    expect(hasText(get(r, 'not-loaded'), 'Failed to load this pad: gone')).toBe(true);
  });

  it('renames on submit, ignoring an empty or unchanged name', async () => {
    padApi.patchPad.mockReturnValue(new Promise(() => {}));
    const r = await mount(<PadScreen />);
    await press(r, 'pad-name');
    await actAsync(() => get(r, 'pad-name-input').props['onChangeText']('Renamed'));
    await actAsync(() => get(r, 'pad-name-input').props['onSubmitEditing']());
    await vi.waitFor(() =>
      expect(padApi.patchPad).toHaveBeenCalledWith('p1', { name: 'Renamed' }, expect.anything()),
    );
    expect(hasText(get(r, 'pad-name'), 'Renamed')).toBe(true);

    await press(r, 'pad-name');
    await actAsync(() => get(r, 'pad-name-input').props['onChangeText']('   '));
    await actAsync(() => get(r, 'pad-name-input').props['onBlur']());
    expect(padApi.patchPad).toHaveBeenCalledTimes(1);
  });

  it('keeps a refused rename in the outbox, with no toast', async () => {
    padApi.patchPad.mockRejectedValue(new Error('nope'));
    const r = await mount(<PadScreen />);
    await press(r, 'pad-name');
    await actAsync(() => get(r, 'pad-name-input').props['onChangeText']('X'));
    await actAsync(() => get(r, 'pad-name-input').props['onSubmitEditing']());
    await vi.waitFor(() => expect(outbox.list()[0]?.failure?.detail).toContain('nope'));
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('opens the owning chat', async () => {
    const r = await mount(<PadScreen />);
    await press(r, 'pad-open-chat');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
  });

  it('Delete is confirmed, then deletes and goes back; a failure is reported', async () => {
    const r = await mount(<PadScreen />);
    await press(r, 'pad-delete');
    const alert = __getLastAlert()!;
    expect(api.deletePad).not.toHaveBeenCalled();
    await actAsync(() => alert.buttons!.find((b) => b.style === 'destructive')!.onPress!());
    await flush();
    expect(api.deletePad).toHaveBeenCalledWith('p1');
    expect(routerMock.back).toHaveBeenCalled();

    vi.mocked(api.deletePad).mockRejectedValueOnce(new Error('locked'));
    await press(r, 'pad-delete');
    await actAsync(() =>
      __getLastAlert()!.buttons!.find((b) => b.style === 'destructive')!.onPress!(),
    );
    await flush();
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('locked'))).toBe(true);
  });

  it('polls the Pad so badges follow edits', async () => {
    vi.useFakeTimers();
    const r = renderRN(<PadScreen />);
    mounted.push(r);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5001);
    });
    expect(padApi.getPad).toHaveBeenCalledTimes(2);
    act(() => get(r, 'pad-back').props['onPress']());
    expect(routerMock.back).toHaveBeenCalled();
  });
});
