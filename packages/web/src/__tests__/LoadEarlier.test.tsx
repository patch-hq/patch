// The invisible sentinel at the top of a transcript (spec/05 § Loading): while
// older history exists it asks for the page before what is held, as it nears
// the viewport, until the screen is filled or the start is reached.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { HistoryLedger } from '@patch/wire';
import { LoadEarlier } from '../chat/timeline/TurnStatus.js';
import type { Connection } from '@patch/client';
import { setActiveWs } from '../api/ws.js';

class FakeObserver {
  static live: FakeObserver[] = [];
  constructor(
    public callback: (seen: Array<{ isIntersecting: boolean }>) => void,
    public options: IntersectionObserverInit,
  ) {
    FakeObserver.live.push(this);
  }
  observe(): void {}
  disconnect(): void {
    FakeObserver.live = FakeObserver.live.filter((o) => o !== this);
  }
  see(): void {
    this.callback([{ isIntersecting: true }]);
  }
}

let ledger: HistoryLedger;
const loadEarlier = vi.fn();

beforeEach(() => {
  FakeObserver.live = [];
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
  ledger = new HistoryLedger();
  loadEarlier.mockReset();
  loadEarlier.mockImplementation((chatId: string) => ledger.earlier(chatId));
  setActiveWs({ history: ledger, loadEarlier } as unknown as Connection);
});

afterEach(() => setActiveWs(null));

describe('LoadEarlier', () => {
  it('renders nothing, and observes nothing, without older history', () => {
    ledger.restore('c1', { first: 0, last: 9, atStart: true });
    const { container } = render(<LoadEarlier chatId="c1" />);
    expect(container).toBeEmptyDOMElement();
    expect(FakeObserver.live).toHaveLength(0);
  });

  it('is invisible: no text and no button', () => {
    ledger.restore('c1', { first: 5, last: 9, atStart: false });
    const { container } = render(<LoadEarlier chatId="c1" />);
    expect(container.textContent).toBe('');
    expect(container.querySelector('button')).toBeNull();
  });

  it('keeps loading on a short transcript until the start is reached', () => {
    ledger.restore('c1', { first: 6, last: 9, atStart: false });
    render(<LoadEarlier chatId="c1" />);
    expect(FakeObserver.live[0]!.options.rootMargin).toBe('600px 0px');

    act(() => FakeObserver.live[0]!.see());
    expect(loadEarlier).toHaveBeenCalledTimes(1);
    expect(FakeObserver.live).toHaveLength(0);

    act(() => {
      ledger.answered({
        type: 'chat.history',
        requestId: 'h1',
        chatId: 'c1',
        entries: [{ seq: 3 }],
        more: true,
        through: 9,
        pending: [],
        queued: [],
      } as never);
    });
    expect(FakeObserver.live).toHaveLength(1);
    act(() => FakeObserver.live[0]!.see());
    expect(loadEarlier).toHaveBeenCalledTimes(2);

    act(() => {
      ledger.answered({
        type: 'chat.history',
        requestId: 'h2',
        chatId: 'c1',
        entries: [{ seq: 0 }],
        more: false,
        through: 9,
        pending: [],
        queued: [],
      } as never);
    });
    expect(FakeObserver.live).toHaveLength(0);
  });
});
