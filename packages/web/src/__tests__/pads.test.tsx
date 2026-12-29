// spec/14 § Pads — the web half: the Pads page, a Pad card in the transcript, a
// Pad open in a tab, New Pad, and the screen capture.

import { api as sharedApi } from '@patch/client';
import type { PadView } from '@patch/wire';
import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { findTab } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useUiStore } from '../stores/uiStore.js';
import { PadsPage } from '../components/PadsPage.js';
import { PadCard } from '../components/PadCard.js';
import { PadPane } from '../components/PadPane.js';
import * as recorder from '../lib/voiceRecorder.js';
import { NewPadPage } from '../components/NewPadPage.js';
import { openRef } from '../lib/open.js';
import { captureDocument } from '../lib/padCapture.js';
import { chat, group, groupRefs, layout, single, ws } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
const padRef = (padId: string): Ref => ({ kind: 'pad', padId });

const pad = (over: Partial<PadView> = {}): PadView => ({
  id: 'care',
  name: 'Care screens',
  app: 'Dog Log',
  chatId: 'c1',
  device: 'phone',
  createdAt: 1,
  updatedAt: Date.now(),
  pending: 0,
  working: false,
  screens: [{ id: 'home', name: 'Home', path: 'index.html', pending: 0, thumbUrl: null }],
  screensError: null,
  frameUrl: '/api/padx/care/sig/',
  share: null,
  thumbUrl: null,
  thumbError: null,
  ...over,
});

function wrap(ui: Parameters<typeof render>[0]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui as never}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  store().load(single([chat('c1')]));
  useChatStore.getState()._reset();
  useChatStore
    .getState()
    .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/x' } as never);
  useChatStore.getState().patchRow('c1', { name: 'Puppy Care Logging' });
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem('patch.pads.opened.v1');
});

describe('PadsPage', () => {
  it('groups pads by app, badges Working or the pending count, and searches', async () => {
    vi.spyOn(sharedApi, 'listPads').mockResolvedValue({
      pads: [
        pad(),
        pad({ id: 'w', name: 'Weight', pending: 0, working: true }),
        pad({ id: 'p', name: 'Chat header', app: 'Patch', device: 'desktop', pending: 3 }),
        pad({ id: 'n', name: 'Scratch', app: null }),
      ],
    });
    wrap(<PadsPage />);
    await screen.findByTestId('pads-group-Dog Log');
    expect(screen.getByTestId('pads-group-Patch')).toBeInTheDocument();
    // Pads for no app are grouped as Other, after the named apps.
    const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(heads.at(-1)).toMatch(/^Other/);
    expect(screen.getByTestId('pad-badge-w')).toHaveTextContent('Working');
    expect(screen.getByTestId('pad-badge-p')).toHaveTextContent('3 changes');
    expect(screen.queryByTestId('pad-badge-care')).not.toBeInTheDocument();
    // The owning chat is named on the card.
    expect(
      within(screen.getByTestId('pad-tile-care')).getByText('Puppy Care Logging'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('pads-search'), { target: { value: 'header' } });
    expect(screen.queryByTestId('pad-tile-care')).not.toBeInTheDocument();
    expect(screen.getByTestId('pad-tile-p')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('pads-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('pads-empty')).toBeInTheDocument();
  });

  it('opens a pad in this tab, and New Pad opens the form', async () => {
    vi.spyOn(sharedApi, 'listPads').mockResolvedValue({ pads: [pad()] });
    wrap(<PadsPage />);
    fireEvent.click(await screen.findByTestId('pad-tile-care'));
    expect(findTab(store(), padRef('care'))).toBeDefined();
    fireEvent.click(screen.getByTestId('pads-new'));
    expect(findTab(store(), { kind: 'newPad' })).toBeDefined();
  });

  it('shows the failure instead of an empty list when the server errors', async () => {
    vi.spyOn(sharedApi, 'listPads').mockRejectedValue(new Error('HTTP 500'));
    wrap(<PadsPage />);
    expect(await screen.findByTestId('pads-error')).toHaveTextContent('HTTP 500');
  });
});

describe('PadCard', () => {
  it('names the pad, its screens and state, and adds it to the group', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(
      pad({
        pending: 2,
        screens: [
          pad().screens[0]!,
          { id: 'b', name: 'B', path: 'b.html', pending: 0, thumbUrl: null },
        ],
      }),
    );
    wrap(<PadCard padId="care" title="Care screens" />);
    await screen.findByText('2 screens');
    expect(screen.getByText('2 changes')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('pad-card-open'));
    expect(findTab(store(), padRef('care'))).toBeDefined();
    expect(groupRefs()[0]).toContainEqual(padRef('care'));
  });
  it('says so when the pad is gone, and cannot be opened', async () => {
    vi.spyOn(sharedApi, 'getPad').mockRejectedValue(new Error('no pad "care"'));
    wrap(<PadCard padId="care" title="Care screens" />);
    expect(await screen.findByTestId('pad-card-error')).toHaveTextContent('no pad "care"');
    expect(screen.getByTestId('pad-card-open')).toBeDisabled();
  });
});

describe('PadPane', () => {
  it('frames the editor from its signed url under the pad’s name', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad({ working: true }));
    wrap(<PadPane padId="care" />);
    const frame = await screen.findByTestId('pad-frame');
    expect(frame).toHaveAttribute('src', '/api/padx/care/sig/');
    expect(frame).not.toHaveAttribute('title');
    expect(screen.getByText('Dog Log')).toBeInTheDocument();
    expect(screen.getByText('Working')).toBeInTheDocument();
  });
  it('a Pad never opened on this device waits for the link instead of framing a page it cannot load', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    usePresenceStore.getState().setConnection('reconnecting');
    wrap(<PadPane padId="care" />);
    expect(await screen.findByTestId('load-waiting')).toHaveTextContent(
      "Opens when you're back online",
    );
    expect(screen.queryByTestId('pad-frame')).toBeNull();
  });
  it('a Pad that has opened here is framed offline too, and a frame loaded online counts as opened', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    const { unmount } = wrap(<PadPane padId="care" />);
    fireEvent.load(await screen.findByTestId('pad-frame'));
    unmount();
    usePresenceStore.getState().setConnection('reconnecting');
    wrap(<PadPane padId="care" />);
    expect(await screen.findByTestId('pad-frame')).toBeInTheDocument();
    expect(screen.queryByTestId('pad-opens-online')).toBeNull();
  });
  it('dictates for the frame: records on start, transcribes on stop, answers with the words', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    const clip = new Blob(['x']);
    const stop = vi.fn().mockResolvedValue(clip);
    vi.spyOn(recorder, 'startRecording').mockResolvedValue({
      stop,
      cancel: vi.fn(),
      onLevel: vi.fn(),
      onPcm: vi.fn(),
    });
    const tx = vi
      .spyOn(api, 'voiceTranscribe')
      .mockResolvedValue({ ok: true, transcript: ' make it bigger ' });
    wrap(<PadPane padId="care" />);
    const frame = (await screen.findByTestId('pad-frame')) as HTMLIFrameElement;
    const win = frame.contentWindow!;
    const sent = vi.spyOn(win, 'postMessage');
    const say = (action: string) =>
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'pad:dictate', action }, source: win }),
      );
    say('start');
    await waitFor(() => expect(recorder.startRecording).toHaveBeenCalled());
    say('stop');
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        { type: 'pad:dictation', status: 'done', text: 'make it bigger' },
        '*',
      ),
    );
    expect(tx).toHaveBeenCalledWith({ name: 'voice.wav', source: clip });
  });
  it('tells the frame when dictation fails, instead of leaving the mic spinning', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    vi.spyOn(recorder, 'startRecording').mockRejectedValue(new Error('mic denied'));
    wrap(<PadPane padId="care" />);
    const frame = (await screen.findByTestId('pad-frame')) as HTMLIFrameElement;
    const win = frame.contentWindow!;
    const sent = vi.spyOn(win, 'postMessage');
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'pad:dictate', action: 'start' }, source: win }),
    );
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        { type: 'pad:dictation', status: 'error', message: 'mic denied' },
        '*',
      ),
    );
  });
  it('sends for the editor in its own frame, and for no other window that asks', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    const send = vi.spyOn(api, 'sendPad').mockResolvedValue({});
    wrap(<PadPane padId="care" />);
    const frame = (await screen.findByTestId('pad-frame')) as HTMLIFrameElement;
    const win = frame.contentWindow!;
    const sent = vi.spyOn(win, 'postMessage');
    const other = document.body.appendChild(document.createElement('iframe'));
    const ask = (source: Window) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'pad:send', id: 'care', batch: 'abcdef012345', message: 'Bigger' },
          source,
        }),
      );
    ask(window);
    ask(other.contentWindow!);
    expect(send).not.toHaveBeenCalled();
    ask(win);
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith({ type: 'pad:sent', batch: 'abcdef012345', ok: true }, '*'),
    );
    expect(send.mock.calls).toEqual([['care', 'abcdef012345', 'Bigger']]);
    other.remove();
  });
  it('says why when the pad’s screens cannot be read, instead of a blank frame', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(
      pad({ screensError: 'pad.json is not valid JSON' }),
    );
    wrap(<PadPane padId="care" />);
    expect(await screen.findByTestId('pad-screens-error')).toHaveTextContent('not valid JSON');
    expect(screen.queryByTestId('pad-frame')).not.toBeInTheDocument();
  });
  it('shares read-only: picks a mode, shows the link, and can issue a new one', async () => {
    const get = vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    const patch = vi
      .spyOn(api, 'patchPad')
      .mockResolvedValue(pad({ share: { mode: 'link', url: '/api/shared/abc/' } }));
    wrap(<PadPane padId="care" />);
    fireEvent.click(await screen.findByTestId('pad-share'));
    expect(screen.queryByTestId('pad-share-url')).not.toBeInTheDocument();
    get.mockResolvedValue(pad({ share: { mode: 'link', url: '/api/shared/abc/' } }));
    fireEvent.change(screen.getByTestId('pad-share-mode'), { target: { value: 'link' } });
    await waitFor(() => expect(patch).toHaveBeenCalledWith('care', { share: 'link' }));
    expect(await screen.findByTestId('pad-share-url')).toHaveValue(
      `${window.location.origin}/api/shared/abc/`,
    );
    fireEvent.click(screen.getByTestId('pad-share-rotate'));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('care', { share: 'link', rotate: true }),
    );
  });
  it('deletes after a confirmation and closes its tab', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    const del = vi.spyOn(api, 'deletePad').mockResolvedValue(null);
    vi.spyOn(useUiStore.getState(), 'confirm').mockResolvedValue(true);
    openRef(padRef('care'), 'add');
    wrap(<PadPane padId="care" />);
    fireEvent.click(await screen.findByTestId('pad-delete'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('care'));
    await waitFor(() => expect(findTab(store(), padRef('care'))).toBeUndefined());
  });
});

describe('NewPadPage', () => {
  beforeEach(() => {
    store().load(layout(group('g1', 'np'), 'g1', ws('np', [{ kind: 'newPad', chatId: 'c1' }])));
    focusChat('c1');
    vi.spyOn(api, 'padLibrary').mockResolvedValue({
      apps: [
        {
          app: 'Dog Log',
          screens: [
            { padId: 'care', screenId: 'home', name: 'Home', thumbUrl: null, device: 'phone' },
          ],
        },
      ],
    });
  });

  it('offers Blank, Patch and the apps earlier pads captured; Create needs a name and a chat', async () => {
    wrap(<NewPadPage chatId="c1" tabId="np-t0" />);
    await screen.findByTestId('new-pad-based-Dog Log');
    expect(screen.getByTestId('new-pad-based-blank')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('new-pad-based-Patch')).toBeInTheDocument();
    expect(screen.getByTestId('new-pad-create')).toBeDisabled();
    fireEvent.change(screen.getByTestId('new-pad-name'), { target: { value: 'Header' } });
    expect(screen.getByTestId('new-pad-create')).toBeEnabled();
  });

  it('lists an app’s earlier captures to start from, and creates from them', async () => {
    const create = vi
      .spyOn(api, 'createPad')
      .mockResolvedValue(pad({ id: 'new', name: 'Derived' }));
    wrap(<NewPadPage chatId="c1" tabId="np-t0" />);
    fireEvent.click(await screen.findByTestId('new-pad-based-Dog Log'));
    fireEvent.click(await screen.findByTestId('new-pad-lib-care-home'));
    fireEvent.change(screen.getByTestId('new-pad-name'), { target: { value: 'Derived' } });
    fireEvent.click(screen.getByTestId('new-pad-phone'));
    fireEvent.click(screen.getByTestId('new-pad-create'));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toEqual({
      name: 'Derived',
      app: 'Dog Log',
      device: 'phone',
      chatId: 'c1',
      from: [{ padId: 'care', screenId: 'home' }],
    });
    // …and the new pad takes this tab's place.
    await waitFor(() => expect(findTab(store(), padRef('new'))).toBeDefined());
    expect(findTab(store(), { kind: 'newPad', chatId: 'c1' })).toBeUndefined();
  });

  it('chooses no chat when the focused tab is a special thread the list leaves out', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.spawned',
      hostId: 'd1',
      chatId: 'thread_manager',
      folder: '/m',
    } as never);
    store().load(single([chat('thread_manager')]));
    wrap(<NewPadPage tabId="np-t0" />);
    fireEvent.change(await screen.findByTestId('new-pad-name'), { target: { value: 'Header' } });
    expect(screen.getByTestId('new-pad-chat')).toHaveValue('');
    expect(screen.getByTestId('new-pad-chat')).toHaveDisplayValue('Choose a chat');
    expect(screen.getByTestId('new-pad-create')).toBeDisabled();
  });

  it('a blank pad sends no screens at all', async () => {
    const create = vi.spyOn(api, 'createPad').mockResolvedValue(pad({ id: 'blank' }));
    wrap(<NewPadPage chatId="c1" tabId="np-t0" />);
    fireEvent.change(await screen.findByTestId('new-pad-name'), { target: { value: 'Scratch' } });
    fireEvent.click(screen.getByTestId('new-pad-create'));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toEqual({ name: 'Scratch', device: 'desktop', chatId: 'c1' });
  });

  it('reports a failed create instead of opening anything', async () => {
    vi.spyOn(api, 'createPad').mockRejectedValue(
      new Error('chatId "c1" is not a chat on this server'),
    );
    const push = vi.spyOn(useUiStore.getState(), 'pushError');
    wrap(<NewPadPage chatId="c1" tabId="np-t0" />);
    fireEvent.change(await screen.findByTestId('new-pad-name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByTestId('new-pad-create'));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(push.mock.calls[0]![1]!.detail).toMatchObject({
      message: expect.stringContaining('not a chat'),
    });
    expect(findTab(store(), padRef('blank'))).toBeUndefined();
  });
});

describe('captureDocument', () => {
  it('flattens the styles into one <style>, drops scripts, neutralises links and keeps what is typed', async () => {
    document.head.innerHTML = '<style>.hero{color:rgb(1,2,3)}</style><script>window.x=1</script>';
    document.body.innerHTML =
      '<a href="/jobs">Jobs</a><input id="i"><textarea id="t"></textarea><div class="hero" contenteditable="true">Hi</div>';
    (document.getElementById('i') as HTMLInputElement).value = 'typed';
    (document.getElementById('t') as HTMLTextAreaElement).value = 'long text';
    const html = await captureDocument();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toMatch(/<style>[^<]*\.hero/);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('href="#"');
    expect(html).toContain('value="typed"');
    expect(html).toContain('>long text</textarea>');
    expect(html).not.toContain('contenteditable');
  });

  it('inlines assets a stylesheet or image points at, and fails loudly when one cannot be', async () => {
    document.head.innerHTML = '<style>.bg{background-image:url("/bg.woff2")}</style>';
    document.body.innerHTML = '<img src="/logo.png">';
    const ok = vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob(['abc'], { type: 'font/woff2' }),
    }));
    vi.stubGlobal('fetch', ok);
    const html = await captureDocument();
    expect(html).toMatch(/url\(["']?data:font\/woff2;base64,/);
    expect(html).toMatch(/<img src="data:/);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
    await expect(captureDocument()).rejects.toThrow(/could not inline .*HTTP 404/);
    vi.unstubAllGlobals();
  });
});
