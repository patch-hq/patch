// The usage-limit card under the last message (spec/12 § A usage or rate limit): why the turn is
// not running, when it lifts, and the ways past it.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OwedLimit } from '@patch/wire';
import { renderRN, findHost, queryHost, byTestId, hasText, actSync } from './testUtils/render';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { type ChatRow, usePresenceStore } from '@patch/client';
import { putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import '../src/stores/composerAttachmentStore';

const wsSend = vi.hoisted(() => vi.fn());
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend }) }));
const apiMocks = vi.hoisted(() => ({
  models: vi.fn(),
  continueChat: vi.fn(),
}));
mockClientApi(apiMocks);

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
  putSettings({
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
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetRouterMock();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({ hosts: {}, connection: 'connected' });
  accounts(['a']);
});

describe('RateLimitCard', () => {
  it('draws nothing for a chat with no limit', () => {
    const r = renderRN(
      <RateLimitCard row={{ ...row(), chatStatus: { state: 'idle', since: 0 } }} />,
    );
    expect(queryHost(r.root, byTestId('rate-limit-card'))).toBeNull();
  });

  it('names the limit and counts down to the stated reset; there is no Continue to press', () => {
    const r = renderRN(<RateLimitCard row={row({ resetsAt: Date.now() + 16 * 60_000 })} />);
    expect(hasText(findHost(r.root, byTestId('rate-limit-heading')), 'Session limit')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('rate-limit-countdown')), 'Resets in')).toBe(true);
    expect(queryHost(r.root, byTestId('rate-limit-send'))).toBeNull();
  });

  it('says it carries on by itself, and has no countdown when no reset was stated', () => {
    const r = renderRN(<RateLimitCard row={row()} />);
    expect(hasText(findHost(r.root, byTestId('rate-limit-next')), 'by itself')).toBe(true);
    expect(queryHost(r.root, byTestId('rate-limit-countdown'))).toBeNull();
  });

  it('an Automatic chat offers no account move: it walks the accounts itself', () => {
    accounts(['a', 'b']);
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a' })} />);
    expect(queryHost(r.root, byTestId('rate-limit-account-b'))).toBeNull();
  });

  it('a pinned chat names its account, offers Automatic then the others, and waits for the host after a choice', async () => {
    accounts(['a', 'b']);
    const pinned = { ...row({ accountId: 'a' }), preferredAccountId: 'a' } as ChatRow;
    const r = renderRN(<RateLimitCard row={pinned} />);
    expect(hasText(findHost(r.root, byTestId('rate-limit-next')), 'Set to a')).toBe(true);
    expect(queryHost(r.root, byTestId('rate-limit-account-a'))).toBeNull();
    expect(hasText(findHost(r.root, byTestId('rate-limit-account-auto')), 'Use Automatic')).toBe(
      true,
    );
    actSync(() => findHost(r.root, byTestId('rate-limit-account-b')).props.onPress());
    await vi.waitFor(() =>
      expect(wsSend).toHaveBeenCalledWith({
        type: 'chat.account_request',
        chatId: 'c1',
        preferredAccountId: 'b',
      }),
    );
    expect(findHost(r.root, byTestId('rate-limit-account-auto')).props.disabled).toBe(true);
  });

  it('another provider with room is a row that drafts a linked chat on its model', async () => {
    accounts(['a'], ['o']);
    apiMocks.models.mockResolvedValue({ models: [{ id: 'openai/gpt-5-codex', label: 'GPT-5' }] });
    apiMocks.continueChat.mockResolvedValue({ draft: { id: 'draft1' } });
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a' })} />);
    actSync(() => findHost(r.root, byTestId('rate-limit-provider-codex')).props.onPress());
    await vi.waitFor(() =>
      expect(apiMocks.continueChat).toHaveBeenCalledWith('c1', { model: 'openai/gpt-5-codex' }),
    );
    await vi.waitFor(() => expect(routerMock.push).toHaveBeenCalled());
  });

  it('a provider with no model to move to is said, not skipped', async () => {
    accounts(['a'], ['o']);
    apiMocks.models.mockResolvedValue({ models: [] });
    const r = renderRN(<RateLimitCard row={row({ accountId: 'a' })} />);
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
