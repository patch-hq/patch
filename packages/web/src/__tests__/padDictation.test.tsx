// Nothing dictated into a Pad's note may be lost (spec/07 § Dictation into the
// composer — a Pad's notes). The recording used to belong to the pane: leaving
// the Pad cancelled it, and a read that failed or landed after the note had gone
// was dropped. It now belongs to lib/padDictation, with the pane only binding
// the frame it currently has.

import { api as sharedApi } from '@patch/client';
import type { PadView } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { PadPane } from '../components/PadPane.js';
import * as recorder from '../lib/voiceRecorder.js';
import * as previews from '../lib/dictationPreview.js';
import { forwardFrameKey } from '../lib/padFrameKeys.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { composerHotkeyDown } from '../lib/composerMic.js';
import { intersect } from './setup.js';
import { onMacKeyboard } from './helpers/macKeyboard.js';

onMacKeyboard();

const pad = (): PadView => ({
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
});

function wrap() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <PadPane padId="care" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const session = () => useDictationSessionStore.getState().session;

describe('a Pad dictation', () => {
  const clip = new Blob(['x']);
  let rec: { stop: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
  let partial: (t: string) => void;

  beforeEach(() => {
    useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
    useUiStore.setState({ errors: [] });
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue(pad());
    rec = { stop: vi.fn().mockResolvedValue(clip), cancel: vi.fn() };
    vi.spyOn(recorder, 'startRecording').mockResolvedValue({
      ...rec,
      onLevel: vi.fn(),
      onPcm: vi.fn(),
    });
    vi.spyOn(previews, 'startDictationPreview').mockImplementation((_c, cbs) => {
      partial = cbs.onPartial;
      return { push: vi.fn(), finish: async () => '', stop: vi.fn() };
    });
  });
  afterEach(() => {
    // Whatever a test left running must not leak into the next.
    session()?.controls.cancel();
    vi.restoreAllMocks();
  });

  async function frameOf(ui: ReturnType<typeof wrap>) {
    void ui;
    const frame = (await screen.findByTestId('pad-frame')) as HTMLIFrameElement;
    const win = frame.contentWindow!;
    const sent = vi.spyOn(win, 'postMessage');
    const say = (data: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { data, source: win }));
      });
    return { sent, say };
  }

  it('counts a note box scrolled out of the frame, or the frame scrolled out of the page, as off screen', async () => {
    const ui = wrap();
    const { say } = await frameOf(ui);
    say({ type: 'pad:dictate', action: 'start' });
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    await act(async () => {});
    expect(session()?.targetVisible).toBe(true);

    // The frame reports its note box leaving, then coming back.
    say({ type: 'pad:dictate-visible', visible: false });
    expect(session()?.targetVisible).toBe(false);
    say({ type: 'pad:dictate-visible', visible: true });
    expect(session()?.targetVisible).toBe(true);

    // The pane's own frame scrolled out of the page.
    const frame = screen.getByTestId('pad-frame');
    act(() => intersect(frame, false));
    expect(session()?.targetVisible).toBe(false);
    act(() => intersect(frame, true));
    expect(session()?.targetVisible).toBe(true);
  });

  it('is not cancelled by leaving the Pad, and shows its live words as a session', async () => {
    const ui = wrap();
    const { say } = await frameOf(ui);
    say({ type: 'pad:dictate', action: 'start' });
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    expect(session()?.target).toMatchObject({ kind: 'pad', id: 'care', label: 'Care screens' });
    expect(session()?.targetVisible).toBe(true);

    ui.unmount();
    expect(rec.cancel).not.toHaveBeenCalled();
    expect(session()?.targetVisible).toBe(false);
    act(() => partial('make it bigger'));
    expect(session()?.partial).toBe('make it bigger');
  });

  it('holds words read while the Pad was away and gives them to its frame when it is back', async () => {
    vi.spyOn(api, 'voiceTranscribe').mockResolvedValue({
      ok: true,
      transcript: ' make it bigger ',
    });
    const first = wrap();
    const a = await frameOf(first);
    a.say({ type: 'pad:dictate', action: 'start' });
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    first.unmount();

    // The pop-up's Keep button, with the Pad gone.
    act(() => session()!.controls.stop());
    await waitFor(() => expect(session()).toBeNull());

    const second = wrap();
    const b = await frameOf(second);
    expect(b.sent).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'done' }), '*');
    // The frame loads and reports its state: the waiting words arrive.
    b.say({ type: 'pad:state', id: 'care', name: 'Care screens', pending: 0, working: false });
    expect(b.sent).toHaveBeenCalledWith(
      { type: 'pad:dictation', status: 'done', text: 'make it bigger' },
      '*',
    );
  });

  it('keeps the recording when reading it fails, so Retry can read it again', async () => {
    const tx = vi
      .spyOn(api, 'voiceTranscribe')
      .mockRejectedValueOnce(new Error('quota'))
      .mockResolvedValueOnce({ ok: true, transcript: 'darker blue' });
    const ui = wrap();
    const { say, sent } = await frameOf(ui);
    say({ type: 'pad:dictate', action: 'start' });
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    say({ type: 'pad:dictate', action: 'stop' });
    await waitFor(() => expect(session()?.phase).toBe('error'));
    expect(session()?.error).toBe('quota');
    expect(session()?.controls.retry).toBeDefined();
    expect(sent).toHaveBeenCalledWith(
      { type: 'pad:dictation', status: 'error', message: 'quota' },
      '*',
    );

    act(() => session()!.controls.retry!());
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        { type: 'pad:dictation', status: 'done', text: 'darker blue' },
        '*',
      ),
    );
    expect(tx).toHaveBeenCalledTimes(2);
    expect(tx).toHaveBeenNthCalledWith(2, { name: 'voice.wav', source: clip });
    expect(session()).toBeNull();
  });

  it('says so when nothing was heard, rather than landing nothing', async () => {
    vi.spyOn(api, 'voiceTranscribe').mockResolvedValue({ ok: true, transcript: '  ' });
    const ui = wrap();
    const { say, sent } = await frameOf(ui);
    say({ type: 'pad:dictate', action: 'start' });
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    say({ type: 'pad:dictate', action: 'stop' });
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        { type: 'pad:dictation', status: 'error', message: 'nothing was heard' },
        '*',
      ),
    );
  });

  it('the dictate chord ends it from anywhere instead of starting a second recording', async () => {
    vi.spyOn(api, 'voiceTranscribe').mockResolvedValue({ ok: true, transcript: 'one' });
    const ui = wrap();
    const { say } = await frameOf(ui);
    say({ type: 'pad:dictate', action: 'start' });
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    expect(composerHotkeyDown('c1', 1)).toBe(true);
    await waitFor(() => expect(session()).toBeNull());
    expect(recorder.startRecording).toHaveBeenCalledTimes(1);
  });

  it('the chord pressed in the frame toggles the open note, or is replayed on the window', async () => {
    const ui = wrap();
    const { say, sent } = await frameOf(ui);
    const chord = { code: 'KeyD', key: 'D', meta: true, shift: true };
    say({ type: 'pad:key', phase: 'down', note: true, ...chord });
    expect(sent).toHaveBeenCalledWith({ type: 'pad:dictate-toggle' }, '*');

    const seen: string[] = [];
    const on = (e: Event) => seen.push(`${e.type}:${(e as KeyboardEvent).code}`);
    window.addEventListener('keydown', on);
    window.addEventListener('keyup', on);
    say({ type: 'pad:key', phase: 'down', note: false, ...chord });
    say({ type: 'pad:key', phase: 'up', note: false, ...chord });
    window.removeEventListener('keydown', on);
    window.removeEventListener('keyup', on);
    expect(seen).toEqual(['keydown:KeyD', 'keyup:KeyD']);
  });
});

describe('forwardFrameKey', () => {
  it('ignores chords that are not the dictate chord', () => {
    const post = vi.fn();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    forwardFrameKey({ phase: 'down', code: 'KeyZ', key: 'z', meta: true }, post);
    window.removeEventListener('keydown', seen);
    expect(post).not.toHaveBeenCalled();
    expect(seen).not.toHaveBeenCalled();
  });
});
