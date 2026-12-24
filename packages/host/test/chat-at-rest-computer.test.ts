// A chat's browser and screen session end together, where the chat comes to rest: not while a side
// branch of it still runs.

import { describe, expect, it, vi } from 'vitest';
import { chatAtRest, type SettleHost } from '../src/session/settle.js';

function host(sideRunning: boolean) {
  const closeForChat = vi.fn();
  const chatRested = vi.fn();
  const h = {
    turnControl: { sideTurnRunning: () => sideRunning },
    browser: { closeForChat },
    screen: { session: { chatRested } },
    delegates: { onTurnSettled: vi.fn() },
    strays: { note: vi.fn() },
  } as unknown as SettleHost;
  return { h, closeForChat, chatRested };
}

describe('a chat at rest', () => {
  it('closes its browser and ends its screen session', () => {
    const t = host(false);
    chatAtRest(t.h, 'c1');
    expect(t.closeForChat).toHaveBeenCalledWith('c1');
    expect(t.chatRested).toHaveBeenCalledWith('c1');
  });

  it('keeps both while a side branch is still running', () => {
    const t = host(true);
    chatAtRest(t.h, 'c1');
    expect(t.closeForChat).not.toHaveBeenCalled();
    expect(t.chatRested).not.toHaveBeenCalled();
  });
});
