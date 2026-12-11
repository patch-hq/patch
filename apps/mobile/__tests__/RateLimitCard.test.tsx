// The usage-limit card under the last message (spec/12 § A usage or rate limit): why the turn is
// not running, when it lifts, and the ways past it.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OwedLimit } from '@patch/wire';
import { renderRN, findHost, queryHost, byTestId, hasText, actSync } from './testUtils/render';
import { useSettingsStore } from '../src/stores/settingsStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import type { ChatRow } from '../src/stores/types';

const wsSend = vi.hoisted(() => vi.fn());
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend }) }));
const apiMocks = vi.hoisted(() => ({
  models: vi.fn(),
  continueChat: vi.fn(),
}));
vi.mock('../src/api/rest', async (orig) => ({
  ...(await orig<typeof import('../src/api/rest')>()),
  api: apiMocks,
}));

const { RateLimitCard } = await import('../src/components/chat/timeline/RateLimitCard');
const { WakeHoldBubble } = await import('../src/components/chat/timeline/WakeHoldBubble');

const limit = (over: Partial<OwedLimit> = {}): OwedLimit =>
  ({ scope: 'session', message: '', next: 'resume_at_reset', ...over }) as OwedLimit;

const row = (over: Partial<OwedLimit> = {}, model = 'claude-sonnet-5'): ChatRow =>
  ({
    chatId: 'c1',
    hostId: 'd1',
    folder: '/p',
    model,
    chatStatus: { state: 'paused', since: 0, limit: limit(over) },
  }) as ChatRow;

function accounts(claude: string[], codex: string[] = []): void {
  useSettingsStore.setState({
    data: {
      preferences: {},
      shared: {
        version: 1,
        secrets: {
          claude: claude.map((id) => ({ id, label: id, connected: true })),
          codex: codex.map((id) => ({ id, label: id, connected: true, kind: 'chatgpt' })),
          providerKeys: [],
        },
        hosts: [],
      },
    } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetRouterMock();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({ hosts: {} });
  accounts(['a']);
});

describe('RateLimitCard', () => {
  it('draws nothing for a chat with no limit', () => {
    const r = renderRN(
      <RateLimitCard row={{ ...row(), chatStatus: { state: 'idle', since: 0 } }} />,
    );
    expect(queryHost(r.root, byTestId('rate-limit-card'))).toBeNull();
  });

  it('names the limit and counts down to the stated reset; Send waits for it', () => {
    const r = renderRN(<RateLimitCard row={row({ resetsAt: Date.now() + 16 * 60_000 })} />);
    expect(hasText(findHost(r.root, byTestId('rate-limit-heading')), 'Session limit')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('rate-limit-countdown')), 'Resets in')).toBe(true);
    expect(findHost(r.root, byTestId('rate-limit-send')).props.disabled).toBe(true);
  });

  it('says what happens next, and has no countdown when no reset was stated', () => {
    const r = renderRN(<RateLimitCard row={row()} />);
    expect(hasText(findHost(r.root, byTestId('rate-limit-next')), 'Resumes on its own')).toBe(true);
    expect(queryHost(r.root, byTestId('rate-limit-countdown'))).toBeNull();
  });

  it('Continue re-sends the owed turn where the user has to act', () => {
    const r = renderRN(<RateLimitCard row={row({ next: 'ask' })} />);
    const send = findHost(r.root, byTestId('rate-limit-send'));
    expect(hasText(send, 'Continue')).toBe(true);
    actSync(() => send.props.onPress());
    expect(wsSend).toHaveBeenCalledWith({ type: 'chat.resume_now_request', chatId: 'c1' });
  });

  it('another account with room is a row that moves the chat there, then re-sends', () => {
    accounts(['a', 'b']);
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a', next: 'other_account' })} />);
    actSync(() => findHost(r.root, byTestId('rate-limit-account-b')).props.onPress());
    expect(wsSend).toHaveBeenNthCalledWith(1, {
      type: 'chat.account_request',
      chatId: 'c1',
      preferredAccountId: 'b',
    });
    expect(wsSend).toHaveBeenNthCalledWith(2, { type: 'chat.resume_now_request', chatId: 'c1' });
  });

  it('with only one account it says so and offers to add one', () => {
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a', next: 'other_account' })} />);
    expect(hasText(findHost(r.root, byTestId('rate-limit-next')), 'only account')).toBe(true);
    actSync(() => findHost(r.root, byTestId('rate-limit-add-account')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('another provider with room is a row that drafts a linked chat on its model', async () => {
    accounts(['a'], ['o']);
    apiMocks.models.mockResolvedValue({ models: [{ id: 'openai/gpt-5-codex', label: 'GPT-5' }] });
    apiMocks.continueChat.mockResolvedValue({ draft: { id: 'draft1' } });
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a', next: 'switch_provider' })} />);
    actSync(() => findHost(r.root, byTestId('rate-limit-provider-codex')).props.onPress());
    await vi.waitFor(() =>
      expect(apiMocks.continueChat).toHaveBeenCalledWith('c1', { model: 'openai/gpt-5-codex' }),
    );
    await vi.waitFor(() => expect(routerMock.push).toHaveBeenCalled());
  });

  it('a provider with no model to move to is said, not skipped', async () => {
    accounts(['a'], ['o']);
    apiMocks.models.mockResolvedValue({ models: [] });
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a', next: 'switch_provider' })} />);
    actSync(() => findHost(r.root, byTestId('rate-limit-provider-codex')).props.onPress());
    await vi.waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
  });
});

describe('WakeHoldBubble', () => {
  it('says the turn waits for its host to wake, naming the host', () => {
    usePresenceStore.setState({
      hosts: { d1: { hostId: 'd1', host: { hostName: 'homeserver' } } } as never,
    });
    const r = renderRN(<WakeHoldBubble row={{ ...row(), waitingForWakeSince: 5 }} />);
    expect(
      hasText(findHost(r.root, byTestId('wake-hold-bar')), 'Waiting for homeserver to wake'),
    ).toBe(true);
  });

  it('is absent when nothing is held', () => {
    const r = renderRN(<WakeHoldBubble row={{ ...row(), waitingForWakeSince: null }} />);
    expect(queryHost(r.root, byTestId('wake-hold-bar'))).toBeNull();
  });
});
