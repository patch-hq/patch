// A browser tab's own notification (spec/09 § `### desktop`): clicking one goes
// to what it is about, the same places the desktop app's toast goes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showBrowserNotification } from '../lib/browserNotifications.js';
import { useBatchStore } from '../stores/batchStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, layout, shownPath } from './layoutFixtures.js';

const made: { onclick: (() => void) | null }[] = [];

beforeEach(() => {
  made.length = 0;
  useBatchStore.getState().setMode('regular');
  class FakeNotification {
    static permission = 'granted';
    onclick: (() => void) | null = null;
    constructor() {
      made.push(this);
    }
    close(): void {}
  }
  vi.stubGlobal('Notification', FakeNotification);
  useLayoutStore.getState().load(layout(group('g1', [chat('somewhere')]), 'g1'));
});

afterEach(() => vi.unstubAllGlobals());

function click(payload: { chatId: string; hostId?: string; kind?: string }): string {
  showBrowserNotification({ body: 'b', ...payload });
  made.at(-1)?.onclick?.();
  return shownPath();
}

describe('clicking a browser notification', () => {
  it('opens the chat it is about', () => {
    expect(click({ chatId: 'c1' })).toBe('/chats/c1');
  });

  it('opens the batch view for a batch check-in', async () => {
    expect(click({ chatId: 'batch_ready', kind: 'batch' })).toBe('/chats/somewhere');
    await vi.waitFor(() => expect(useBatchStore.getState().mode).toBe('batch'));
    expect(useBatchStore.getState().mode).toBe('batch');
  });

  it('opens Settings → Providers for an expired sign-in', () => {
    expect(click({ chatId: 'x', kind: 'sign-in' })).toBe('/settings/providers');
  });

  it('opens Settings → Hosts for a host health warning', () => {
    expect(click({ chatId: 'x', kind: 'host-health' })).toBe('/settings/hosts');
    click({ chatId: 'x', kind: 'host-health', hostId: 'h 1' });
    expect(shownPath()).toBe('/settings/hosts?host=h+1');
  });

  it('opens nothing for a sign-in request', () => {
    expect(click({ chatId: 'signin-request', kind: 'signin-request' })).toBe('/chats/somewhere');
  });
});
