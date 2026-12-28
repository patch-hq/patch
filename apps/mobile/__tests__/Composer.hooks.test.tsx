// Composer — message hooks (spec/15 § Composer — Message hooks, spec/20-hooks.md).
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  findAllHost,
  findHost,
  queryHost,
  byLabel,
  byType,
  byTestId,
  renderRN,
  update,
  actAsync,
  flush,
  flushMicrotasks,
} from './testUtils/render';
import { useChatStore, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { captureSends } from './testUtils/outbox';
import { resetOutbox } from './testUtils/outbox';
import { useComposerAttachmentStore } from '../src/stores/composerAttachmentStore';
import { __clearAllMmkv } from './stubs/mmkv';
import type { HookCheckResponse } from '@patch/wire/hooks';

const upload = vi.hoisted(() => vi.fn());
const check = vi.fn<(c: string, m: string, n?: unknown) => Promise<HookCheckResponse>>();
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: (c: string, m: string, n?: unknown) => check(c, m, n),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    skills: vi.fn().mockResolvedValue({ skills: [] }),
    uploadAttachment: upload,
    detachAttachments: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

import { Composer } from '../src/components/Composer';

const blockResult = {
  hookId: 'h1',
  hookName: 'Tone',
  status: 'ok' as const,
  decision: 'block' as const,
  analysis: 'Too curt',
  suggestion: 'Please could you…',
  durationMs: 1,
};

let submitSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  useComposerAttachmentStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  submitSpy = captureSends();
  check.mockReset();
  resetOutbox();
});
afterEach(() => submitSpy.mockRestore());

function type(r: ReturnType<typeof renderRN>, text: string) {
  findHost(r.root, byType('TextInput')).props['onChangeText'](text);
  update(r, <Composer chatId="c1" folder="work" />);
}
const press = async (r: ReturnType<typeof renderRN>, label: string) => {
  findHost(r.root, byLabel(label)).props['onPress']();
  await flushMicrotasks();
  update(r, <Composer chatId="c1" folder="work" />);
};
const pressId = async (r: ReturnType<typeof renderRN>, id: string) => {
  findHost(r.root, byTestId(id)).props['onPress']();
  await flushMicrotasks();
  update(r, <Composer chatId="c1" folder="work" />);
};

describe('Composer — message hooks', () => {
  it('says a reply went only once the check has passed it, or it is sent anyway', async () => {
    const onSent = vi.fn();
    const el = <Composer chatId="c1" folder="work" minimal onSent={onSent} />;
    check.mockResolvedValueOnce({ decision: 'block', results: [blockResult] });
    const r = renderRN(el);
    expect(queryHost(r.root, byTestId('composer-actions-row'))).toBeNull();
    const send = async (): Promise<void> => {
      findHost(r.root, byType('TextInput')).props['onChangeText']('hello');
      update(r, el);
      findHost(r.root, byLabel('Send message')).props['onPress']();
      await flushMicrotasks();
      update(r, el);
    };
    await send();
    expect(onSent).not.toHaveBeenCalled();
    findHost(r.root, byTestId('hook-block-send-anyway')).props['onPress']();
    await flushMicrotasks();
    expect(onSent).toHaveBeenCalledTimes(1);
    check.mockResolvedValueOnce({ decision: 'pass', results: [] });
    await send();
    expect(onSent).toHaveBeenCalledTimes(2);
  });

  it('echoes the message and clears the box at once; delivery waits for the check', async () => {
    let release!: (r: HookCheckResponse) => void;
    check.mockReturnValue(new Promise((res) => (release = res)));
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'hello');
    await press(r, 'Send message');
    const echoed = (useChatStore.getState().timelines['c1'] ?? []).filter(
      (e) => e.kind === 'message',
    );
    expect(echoed).toHaveLength(1);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    expect(submitSpy).not.toHaveBeenCalled();
    release({ decision: 'pass', results: [] });
    await flushMicrotasks();
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith('c1', 'hello', []);
  });

  it('text typed while the check runs is kept, and the part already sent is not left to be sent again', async () => {
    let release!: (r: HookCheckResponse) => void;
    check.mockReturnValue(new Promise((res) => (release = res)));
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'hello');
    await press(r, 'Send message');
    type(r, 'world');
    release({ decision: 'pass', results: [] });
    await flushMicrotasks();
    update(r, <Composer chatId="c1" folder="work" />);
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0]![1]).toBe('hello');
    // What was sent is gone from the box; what was typed after it stays.
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('world');
  });

  it('an attachment added while the check runs stays in the composer; only the sent one goes', async () => {
    let release!: (r: HookCheckResponse) => void;
    check.mockReturnValue(new Promise((res) => (release = res)));
    const att = (key: string) => ({
      key,
      uri: `file:///${key}.txt`,
      name: `${key}.txt`,
      mimeType: 'text/plain',
      kind: 'file' as const,
      status: 'uploaded' as const,
    });
    const seed = (...list: Array<ReturnType<typeof att>>): void =>
      useComposerAttachmentStore.setState((s) => ({
        byKey: { ...s.byKey, c1: [...(s.byKey['c1'] ?? []), ...list] },
      }));
    seed(att('a'));
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'hello');
    await press(r, 'Send message');
    seed(att('b'));
    release({ decision: 'pass', results: [] });
    await flushMicrotasks();
    expect(useComposerAttachmentStore.getState().byKey['c1']?.map((a) => a.key)).toEqual(['b']);
  });

  it('a block keeps the text, opens the sheet and sends nothing', async () => {
    check.mockResolvedValue({ decision: 'block', results: [blockResult] });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'give me it');
    await press(r, 'Send message');
    expect(findHost(r.root, byTestId('hook-block-sheet'))).toBeTruthy();
    expect(findHost(r.root, byTestId('hook-block-analysis')).props['children']).toBe('Too curt');
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('give me it');
    expect(submitSpy).not.toHaveBeenCalled();
    // The echoed message is taken back out of the stream.
    expect(
      (useChatStore.getState().timelines['c1'] ?? []).filter((e) => e.kind === 'message'),
    ).toEqual([]);
  });

  it('Use suggestion replaces the draft without sending', async () => {
    check.mockResolvedValue({ decision: 'block', results: [blockResult] });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'give me it');
    await press(r, 'Send message');
    await pressId(r, 'hook-use-suggestion-h1');
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('Please could you…');
    expect(queryHost(r.root, byTestId('hook-block-sheet'))).toBeNull();
    expect(submitSpy).not.toHaveBeenCalled();
  });

  it('Edit closes the sheet and leaves the text', async () => {
    check.mockResolvedValue({ decision: 'block', results: [blockResult] });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'give me it');
    await press(r, 'Send message');
    await pressId(r, 'hook-block-edit');
    expect(queryHost(r.root, byTestId('hook-block-sheet'))).toBeNull();
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('give me it');
    expect(submitSpy).not.toHaveBeenCalled();
  });

  it('Send anyway sends the original text without a second check, with no advise note for the block', async () => {
    check.mockResolvedValue({ decision: 'block', results: [blockResult] });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'give me it');
    await press(r, 'Send message');
    await pressId(r, 'hook-block-send-anyway');
    expect(check).toHaveBeenCalledTimes(1);
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(queryHost(r.root, byTestId('hook-block-sheet'))).toBeNull();
  });

  it('a failed hook renders its error in place of an analysis, with no suggestion', async () => {
    check.mockResolvedValue({
      decision: 'block',
      results: [
        blockResult,
        { hookId: 'h2', hookName: 'Slow', status: 'timeout', error: '30s', durationMs: 1 },
        { hookId: 'h3', hookName: 'Broke', status: 'failed', durationMs: 1 },
      ],
    });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'x');
    await press(r, 'Send message');
    const errs = r.root.findAll(
      (i) => i.props?.testID === 'hook-block-error' && typeof i.type === 'string',
    );
    expect(errs.map((e) => e.props['children'].join(''))).toEqual(['Timed out: 30s', 'Failed']);
    expect(queryHost(r.root, byTestId('hook-use-suggestion-h2'))).toBeNull();
  });

  it('advise sends and attaches the note to the sent message', async () => {
    check.mockResolvedValue({
      decision: 'advise',
      results: [
        {
          hookId: 'h4',
          hookName: 'Nudge',
          status: 'ok',
          decision: 'advise',
          analysis: 'a thought',
          durationMs: 1,
        },
      ],
    });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    type(r, 'hello');
    await press(r, 'Send message');
    expect(submitSpy).toHaveBeenCalledTimes(1);
    const msg = (useChatStore.getState().timelines['c1'] ?? []).find((e) => e.kind === 'message');
    expect(msg?.hookAdvise).toEqual([{ hookId: 'h4', hookName: 'Nudge', analysis: 'a thought' }]);
  });
});

// A send with an image shows it once, never twice. The sent message is echoed into the chat
// (its files uploading) the moment Send is pressed, while the hook check is still running; the
// draft's chips must already be gone from the composer by then, and come back when the user edits
// after a block.
describe('Composer — image send while the hook check is running', () => {
  beforeEach(() => {
    upload.mockImplementation((chatId: string, f: { name: string }) =>
      Promise.resolve({
        ok: true,
        ref: {
          id: 'srv-1',
          name: f.name,
          mimeType: 'image/png',
          kind: 'image',
          url: `/x/${chatId}`,
        },
      }),
    );
  });
  afterEach(() => upload.mockReset());

  const chips = (r: ReturnType<typeof renderRN>): number =>
    findAllHost(r.root, byTestId('composer-attachment')).length;

  async function sendWithImage(): Promise<ReturnType<typeof renderRN>> {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      useComposerAttachmentStore
        .getState()
        .attach('c1', { kind: 'chat', chatId: 'c1' }, [
          { uri: 'file:///img.png', name: 'img.png', mimeType: 'image/png' },
        ]);
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chips(r)).toBe(1);
    await actAsync(async () => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    return r;
  }

  it('shows the image in the chat only, not also as a draft chip', async () => {
    check.mockReturnValue(new Promise(() => {}));
    const r = await sendWithImage();
    expect(useChatStore.getState().timelines['c1']?.[0]?.attachments).toHaveLength(1);
    expect(chips(r)).toBe(0);
  });

  it('brings the chip back when the check blocks the send and the user edits', async () => {
    let resolve!: (v: HookCheckResponse) => void;
    check.mockReturnValue(new Promise((res) => (resolve = res)));
    const r = await sendWithImage();
    await actAsync(async () => {
      resolve({ decision: 'block', results: [] });
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(useChatStore.getState().timelines['c1'] ?? []).toHaveLength(0);
    await actAsync(async () => {
      findHost(r.root, byTestId('hook-block-edit')).props['onPress']();
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chips(r)).toBe(1);
  });

  it('releases the image from the draft once the check passes', async () => {
    let resolve!: (v: HookCheckResponse) => void;
    check.mockReturnValue(new Promise((res) => (resolve = res)));
    const r = await sendWithImage();
    await actAsync(async () => {
      resolve({ decision: 'pass', results: [] });
      await flush();
    });
    update(r, <Composer chatId="c1" folder="work" />);
    expect(chips(r)).toBe(0);
    expect(useComposerAttachmentStore.getState().byKey['c1'] ?? []).toHaveLength(0);
  });
});
