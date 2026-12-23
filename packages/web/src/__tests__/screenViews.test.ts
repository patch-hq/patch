// The display page's call and dictation layouts (spec/16 § Screens), built without a browser.

import { describe, it, expect, vi } from 'vitest';
import { callView, chatView, formatClock, type ChatProps } from '../screen/views.js';
import { type ChatRow } from '@patch/client';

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
  const idle = { kind: 'idle' as const, call: nothing, oneWay: nothing, dictate: nothing };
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

  it('offers a call, a one-way call and Dictate when idle', () => {
    const [call, oneWay, dictate] = [vi.fn(), vi.fn(), vi.fn()];
    const v = chatView({ ...base, foot: { kind: 'idle', call, oneWay, dictate } });
    press(v.root, 'Call');
    press(v.root, 'One-way call');
    press(v.root, 'Dictate');
    for (const f of [call, oneWay, dictate]) expect(f).toHaveBeenCalledOnce();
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
