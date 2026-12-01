// The display page's call and dictation layouts (spec/16 § Screens), built without a browser.

import { describe, it, expect, vi } from 'vitest';
import { callView, chatView, formatClock } from '../screen/views.js';
import type { ChatRow } from '../stores/types.js';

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
    expect(v.root.querySelector('.dock button')?.textContent).toBe('Unmute');
  });
  it('writes minutes and seconds', () => {
    expect(formatClock(65_000)).toBe('01:05');
  });
});

describe('chatView', () => {
  const base = { row, items: [], status: null, back: () => {}, call: () => {}, dictate: () => {} };
  it('offers Call this chat and Dictate when idle', () => {
    const call = vi.fn();
    const dictate = vi.fn();
    const v = chatView({ ...base, dictation: null, call, dictate });
    const [c, d] = [...v.root.querySelectorAll('.acts button')] as HTMLButtonElement[];
    expect(c!.textContent).toBe('Call this chat');
    expect(d!.textContent).toBe('Dictate');
    c!.click();
    d!.click();
    expect(call).toHaveBeenCalledOnce();
    expect(dictate).toHaveBeenCalledOnce();
  });
  it('shows the live words with Cancel and Send while dictating; Send waits while transcribing', () => {
    const cancel = vi.fn();
    const send = vi.fn();
    const live = chatView({
      ...base,
      dictation: { words: 'Merge it', status: 'listening', elapsedMs: (n) => n, cancel, send },
    });
    live.tick?.(8000);
    expect(live.root.querySelector('.dict .w')?.textContent).toBe('Merge it');
    expect(live.root.querySelector('.dict .tp')?.textContent).toContain('Listening');
    expect(live.root.querySelector('.dict .num')?.textContent).toBe('0:08');
    const buttons = [...live.root.querySelectorAll('.acts button')] as HTMLButtonElement[];
    buttons.find((b) => b.textContent === 'Cancel')!.click();
    buttons.find((b) => b.textContent === 'Send')!.click();
    expect(cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();

    const busy = chatView({
      ...base,
      dictation: { words: 'Merge it', status: 'transcribing', elapsedMs: () => 0, cancel, send },
    });
    expect(busy.root.querySelector('.dict .tp')?.textContent).toContain('Transcribing');
    expect(
      ([...busy.root.querySelectorAll('.acts button')] as HTMLButtonElement[]).find(
        (b) => b.textContent === 'Send',
      )!.disabled,
    ).toBe(true);
  });
});
