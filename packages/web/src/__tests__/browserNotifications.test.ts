// A browser tab's own notification (spec/09 § `### desktop`): clicking one goes
// to what it is about, the same places the desktop app's toast goes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showBrowserNotification } from '../lib/browserNotifications.js';
import { useBatchStore } from '../stores/batchStore.js';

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
  window.history.pushState({}, '', '/app/chats/somewhere');
});

afterEach(() => vi.unstubAllGlobals());

function click(payload: { chatId: string; hostId?: string; kind?: string }): string {
  showBrowserNotification({ body: 'b', ...payload });
  made.at(-1)?.onclick?.();
  return window.location.pathname;
}

describe('clicking a browser notification', () => {
  it('opens the chat it is about', () => {
    expect(click({ chatId: 'c1' })).toBe('/app/chats/c1');
  });

  it('opens the batch view for a batch check-in', async () => {
    expect(click({ chatId: 'batch_ready', kind: 'batch' })).toBe('/app/chats/somewhere');
    await vi.waitFor(() => expect(useBatchStore.getState().mode).toBe('batch'));
    expect(useBatchStore.getState().mode).toBe('batch');
  });

  it('opens Settings → Providers for an expired sign-in', () => {
    expect(click({ chatId: 'x', kind: 'sign-in' })).toBe('/app/settings/providers');
  });

  it('opens Settings → Hosts for a host health warning', () => {
    expect(click({ chatId: 'x', kind: 'host-health' })).toBe('/app/settings/hosts');
    click({ chatId: 'x', kind: 'host-health', hostId: 'h 1' });
    expect(window.location.pathname + window.location.search).toBe(
      '/app/settings/hosts?host=h%201',
    );
  });

  it('opens nothing for a sign-in request', () => {
    expect(click({ chatId: 'signin-request', kind: 'signin-request' })).toBe(
      '/app/chats/somewhere',
    );
  });
});
