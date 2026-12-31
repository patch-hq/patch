// The display page's call and dictation layouts (spec/16 § Screens), built without a browser.

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  artifactView,
  callView,
  chatView,
  formatClock,
  pageAskView,
  readingMs,
  type ArtifactProps,
  type ChatProps,
} from '../screen/views.js';
import { NO_PAGE_ASKS, type ChatRow } from '@patch/client';

const row = {
  chatId: 'c',
  name: 'Voice e2e target',
  chatStatus: { state: 'idle', since: 1 },
} as unknown as ChatRow;

describe('callView', () => {
  it('shows who, the cost and a running timer, the captions as the hero, and Mute and End', () => {
    const mute = vi.fn();
    const end = vi.fn();
    const v = callView({
      name: 'Patch · Manager',
      note: '',
      cost: { usd: 0.31, estimate: false },
      elapsedMs: (n) => n,
      turns: [
        { who: 'You', text: 'Hold the merge.', you: true, now: false },
        { who: 'Patch', text: 'Understood', you: false, now: true },
      ],
      muted: false,
      mute,
      end,
    });
    v.tick?.(252_000);
    expect(v.root.querySelector('.top .nm')?.textContent).toBe('Patch · Manager');
    expect(v.root.querySelector('.top .cs')?.textContent).toBe('$0.31');
    expect(v.root.querySelector('.top .tm')?.textContent).toBe('04:12');
    expect(v.root.querySelectorAll('.turn')).toHaveLength(2);
    expect(v.root.querySelector('.turn.now .caret')).not.toBeNull();
    const [m, e] = [...v.root.querySelectorAll('.dock button')] as HTMLButtonElement[];
    m!.click();
    e!.click();
    expect(mute).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
  });
  it('says when the line is reconnecting and offers Unmute while muted', () => {
    const v = callView({
      name: 'Patch · Manager',
      note: 'Reconnecting…',
      cost: null,
      elapsedMs: () => 0,
      turns: [],
      muted: true,
      mute: () => {},
      end: () => {},
    });
    expect(v.root.querySelector('.top .nm')?.textContent).toBe('Patch · Manager · Reconnecting…');
    expect(v.root.querySelector('.top .cs')).toBeNull();
    expect(v.root.querySelector('.dock button')?.getAttribute('aria-label')).toBe('Unmute');
  });
  it('writes minutes and seconds', () => {
    expect(formatClock(65_000)).toBe('01:05');
  });
});

describe('chatView', () => {
  const nothing = (): void => {};
  const idle = { kind: 'idle' as const, call: nothing, dictate: nothing };
  const base: ChatProps = {
    row,
    items: [],
    status: null,
    page: null,
    foot: idle,
    back: nothing,
    toPage: nothing,
    openArtifact: nothing,
    earlier: nothing,
  };
  const press = (root: HTMLElement, name: string): void =>
    ([...root.querySelectorAll('.acts button')] as HTMLButtonElement[])
      .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!
      .click();

  it('offers a call and Dictate when idle', () => {
    const [call, dictate] = [vi.fn(), vi.fn()];
    const v = chatView({ ...base, foot: { kind: 'idle', call, dictate } });
    press(v.root, 'Call');
    press(v.root, 'Dictate');
    for (const f of [call, dictate]) expect(f).toHaveBeenCalledOnce();
  });
  it('shows the live words with Cancel and Send while dictating; Send waits while transcribing', () => {
    const cancel = vi.fn();
    const send = vi.fn();
    const foot = {
      kind: 'dictating' as const,
      words: 'Merge it',
      status: 'listening' as const,
      elapsedMs: (n: number) => n,
      cancel,
      send,
    };
    const v = chatView({ ...base, foot });
    v.tick?.(8000);
    expect(v.root.querySelector('.dict .w')?.textContent).toBe('Merge it');
    expect(v.root.querySelector('.dict .tp')?.textContent).toContain('Listening');
    expect(v.root.querySelector('.dict .num')?.textContent).toBe('0:08');
    press(v.root, 'Cancel');
    press(v.root, 'Send');
    expect(cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();

    v.sync({ ...base, foot: { ...foot, status: 'transcribing' } });
    expect(v.root.querySelector('.dict .tp')?.textContent).toContain('Transcribing');
    expect(v.root.querySelector<HTMLButtonElement>('.acts .pri')!.disabled).toBe(true);
  });
  it('grows a message in place and puts earlier ones above it', () => {
    const v = chatView({ ...base, items: [{ key: '5', kind: 'agent', text: 'Rest' }] });
    const node = v.root.querySelector('.m.ag');
    v.sync({
      ...base,
      items: [
        { key: '4', kind: 'me', text: 'And then?' },
        { key: '5', kind: 'agent', text: 'Rest it' },
      ],
    });
    expect([...v.root.querySelectorAll('.m')].map((m) => m.textContent)).toEqual([
      'And then?',
      'Rest it',
    ]);
    expect(v.root.querySelector('.m.ag')).toBe(node);
  });
});

describe('artifactView', () => {
  const nothing = (): void => {};
  const said = [
    { key: '1', you: true, text: 'How long?' },
    { key: '2', you: false, text: 'Ten minutes.' },
  ];
  const base: ArtifactProps = {
    back: nothing,
    foot: { kind: 'idle', call: nothing, dictate: nothing },
    said,
    clock: () => '10:49',
  };
  const dictating = {
    kind: 'dictating' as const,
    words: '',
    status: 'listening' as const,
    elapsedMs: (n: number) => n,
    cancel: nothing,
    send: nothing,
  };
  const named = (root: HTMLElement, name: string): HTMLButtonElement =>
    root.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const up = (root: HTMLElement): boolean =>
    !root.querySelector('.said')!.classList.contains('gone');
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('shows a new answer, fades it once read, and marks Chat for whoever missed it', () => {
    const back = vi.fn();
    const { root, sync } = artifactView({ ...base, back });
    expect(up(root)).toBe(false);
    const next = [said[0]!, { key: '3', you: false, text: 'Turn them now.' }];
    sync({ ...base, back, said: next });
    expect(up(root)).toBe(true);
    vi.advanceTimersByTime(readingMs(next) - 1);
    expect(up(root)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(up(root)).toBe(false);
    expect(named(root, 'Chat').classList.contains('fresh')).toBe(true);
    named(root, 'Chat').click();
    expect(up(root)).toBe(true);
    expect(back).not.toHaveBeenCalled();
    root.querySelector<HTMLElement>('.said .ag')!.click();
    expect(back).toHaveBeenCalledOnce();
    named(root, 'Chat').click();
    expect(up(root)).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(named(root, 'Chat').classList.contains('fresh')).toBe(false);
  });
  it('keeps dictated words up until they are sent, and dropping them brings nothing back', () => {
    const { root, sync } = artifactView(base);
    sync({ ...base, foot: dictating, said: [] });
    expect(up(root)).toBe(false);
    sync({ ...base, foot: dictating, said: [{ key: 'heard', you: true, text: 'It is in' }] });
    vi.advanceTimersByTime(120_000);
    expect(up(root)).toBe(true);
    expect(root.querySelector('.said')!.textContent).toBe('It is in');
    sync(base);
    expect(up(root)).toBe(false);
  });
  it('switches speaking off and on within the call', () => {
    const setSpeaks = vi.fn();
    const call = {
      kind: 'call' as const,
      label: 'On a call',
      speaks: true,
      setSpeaks,
      cost: null,
      muted: false,
      words: '',
      elapsedMs: (n: number) => n,
      mute: nothing,
      end: nothing,
    };
    const { root, sync } = artifactView({ ...base, foot: call });
    named(root, 'Speak').click();
    expect(setSpeaks).toHaveBeenLastCalledWith(false);
    sync({ ...base, foot: { ...call, speaks: false } });
    expect(named(root, 'Speak').getAttribute('aria-pressed')).toBe('false');
    named(root, 'Speak').click();
    expect(setSpeaks).toHaveBeenLastCalledWith(true);
  });
});

describe('pageAskView', () => {
  it('shows what the page asks to send only while its page does, and sends on Send', () => {
    const send = vi.fn();
    const v = pageAskView(send, vi.fn(), vi.fn());
    expect(v.root.hidden).toBe(true);
    const asks = [{ id: '1', text: 'Step done <b>1</b>', answer: vi.fn() }];
    v.show({ ...NO_PAGE_ASKS, asks, ready: false });
    expect(v.root.hidden).toBe(false);
    expect(v.root.querySelector('.page-ask-text')!.textContent).toBe('Step done <b>1</b>');
    const go = [...v.root.querySelectorAll('button')].find((b) => b.textContent === 'Send')!;
    go.click();
    expect(send).not.toHaveBeenCalled();
    v.show({ ...NO_PAGE_ASKS, asks, ready: true });
    go.click();
    expect(send).toHaveBeenCalledTimes(1);
    v.away(true);
    expect(v.root.hidden).toBe(true);
  });

  it('has one line and no buttons for a page that sends by itself', () => {
    const v = pageAskView(vi.fn(), vi.fn(), vi.fn());
    const sent = [{ id: '1', text: 'Step done', answer: vi.fn() }];
    v.show({ ...NO_PAGE_ASKS, sent });
    expect(v.root.hidden).toBe(false);
    expect(v.root.querySelector('.page-ask-text')!.textContent).toBe('1 change sent');
    expect([...v.root.querySelectorAll('button')].every((b) => b.hidden)).toBe(true);
    v.show({ ...NO_PAGE_ASKS, asks: sent });
    expect([...v.root.querySelectorAll('button')].every((b) => b.hidden)).toBe(false);
  });
});
