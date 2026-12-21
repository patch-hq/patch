// The phone's Webhooks screens: the list with its group chips, a webhook's request log, its
// settings, and the chat's Subscribed row and Allow card.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WebhooksList } from '../src/components/webhooks/WebhooksList';
import { RequestsTab } from '../src/components/webhooks/RequestsTab';
import { SettingsTab } from '../src/components/webhooks/SettingsTab';
import { ListeningTab, listeners } from '../src/components/webhooks/ListeningTab';
import { Seg } from '../src/components/webhooks/Seg';
import WebhookScreen from '../app/webhooks/[id]';
import { SubscribedRows } from '../src/components/chat/SubscribedRows';
import { SubscriptionAskCards } from '../src/components/chat/SubscriptionAskCard';
import { subscriptionsOf, useSubscriptionsStore } from '../src/stores/subscriptionsStore';
import { api } from '../src/api/rest';
import { clearDeviceCopies } from '@patch/client';
import { mockClientApi } from './testUtils/mockClientApi';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __lastCopied, __resetClipboard } from './stubs/expo-clipboard';
import {
  actAsync,
  byTestId,
  findAllHost,
  findHost,
  flush,
  hasText,
  renderRN,
  textOf,
} from './testUtils/render';

vi.mock('../src/api/rest', () => ({
  api: {
    listAddresses: vi.fn(),
    listWebhookGroups: vi.fn(),
    listWebhookSubscriptions: vi.fn(),
    webhookRequests: vi.fn(),
    webhookRequest: vi.fn(),
    rotateSecret: vi.fn(),
    endPreviousSecret: vi.fn(),
    answerWebhookSubscription: vi.fn(),
  },
}));

const listJobsSpy = vi.fn();
const check = { type: 'token', from: { in: 'header', name: 'authorization' }, prefix: 'Bearer ' };
const address = (id: string, name: string, groups: string[] = [], extra = {}) => ({
  id,
  name,
  check,
  secret: 'sekret',
  groups,
  jobCount: 0,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const addresses = [address('a1', 'Phone', ['g1', 'g2']), address('a2', 'Doorbell', ['g1'])];
const groups = [
  { id: 'g1', name: 'Personal messages', addresses: ['a1', 'a2'], jobCount: 0, createdAt: 1 },
  { id: 'g2', name: 'All messages', addresses: ['a1'], jobCount: 0, createdAt: 1 },
];
const request = (id: string, body: string, extra = {}) => ({
  id,
  addressId: 'a1',
  at: new Date(2026, 11, 12, 10, 42).getTime(),
  outcome: 'accepted',
  method: 'POST',
  headers: {},
  body,
  bodyBytes: body.length,
  reached: [],
  ...extra,
});

beforeEach(() => {
  clearDeviceCopies();
  mockClientApi({ listJobs: listJobsSpy });
  vi.useRealTimers();
  for (const f of Object.values(api)) (f as ReturnType<typeof vi.fn>).mockReset();
  vi.mocked(api.listAddresses).mockResolvedValue({ addresses } as never);
  vi.mocked(api.listWebhookGroups).mockResolvedValue({ groups } as never);
  listJobsSpy.mockResolvedValue({ jobs: [] });
  vi.mocked(api.listWebhookSubscriptions).mockResolvedValue({ subscriptions: [] });
  __resetRouterMock();
  __resetClipboard();
  useSubscriptionsStore.setState({ byChat: {}, error: null });
});

describe('Seg', () => {
  it('marks the chosen option and reports a tap', () => {
    const onChange = vi.fn();
    const r = renderRN(
      <Seg
        testID="s"
        value="a"
        onChange={onChange}
        options={[
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ]}
      />,
    );
    expect(findHost(r.root, byTestId('s-a')).props.accessibilityState).toEqual({ selected: true });
    findHost(r.root, byTestId('s-b')).props.onPress();
    expect(onChange).toHaveBeenCalledWith('b');
  });
});

describe('WebhooksList', () => {
  it('lists every webhook with the groups it is in, and a chip per group', async () => {
    const r = renderRN(<WebhooksList />);
    await flush();
    expect(hasText(r.root, 'Phone')).toBe(true);
    expect(hasText(r.root, 'Personal messages, All messages')).toBe(true);
    expect(hasText(r.root, 'Doorbell')).toBe(true);
    expect(findAllHost(r.root, byTestId('wh-chip-Personal messages'))).toHaveLength(1);
  });

  it('a chip narrows the list; All widens it again', async () => {
    const r = renderRN(<WebhooksList />);
    await flush();
    await actAsync(() => findHost(r.root, byTestId('wh-chip-All messages')).props.onPress());
    expect(hasText(r.root, 'Phone')).toBe(true);
    expect(hasText(r.root, 'Doorbell')).toBe(false);
    await actAsync(() => findHost(r.root, byTestId('wh-chip-all')).props.onPress());
    expect(hasText(r.root, 'Doorbell')).toBe(true);
  });

  it('a row opens the webhook', async () => {
    const r = renderRN(<WebhooksList />);
    await flush();
    findHost(r.root, byTestId('webhook-row-a2')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/webhooks/a2');
  });

  it('says so when there are none, and when loading fails', async () => {
    vi.mocked(api.listAddresses).mockResolvedValue({ addresses: [] });
    let r = renderRN(<WebhooksList />);
    await flush();
    expect(hasText(r.root, 'No webhooks')).toBe(true);
    vi.mocked(api.listAddresses).mockRejectedValue(new Error('offline'));
    r = renderRN(<WebhooksList />);
    expect(hasText(r.root, 'Loading…')).toBe(true);
    await flush();
    expect(textOf(findHost(r.root, byTestId('webhooks-error')))).toContain('offline');
  });
});

describe('RequestsTab', () => {
  const page = (requests: unknown[], extra = {}) => ({
    requests,
    total: requests.length,
    ...extra,
  });

  it('shows the log newest first, one line per request, with what each woke', async () => {
    vi.mocked(api.webhookRequests).mockResolvedValue(
      page([
        request('r1', '{"app":"Royal Mail"}', {
          reached: [{ jobId: 'j1', name: 'Christmas parcels', status: 'ok' }],
        }),
        request('r2', '{"app":"Tally"}', { outcome: 'rejected' }),
      ]) as never,
    );
    const r = renderRN(<RequestsTab address="a1" />);
    await flush();
    expect(findAllHost(r.root, byTestId('wh-request-row'))).toHaveLength(2);
    expect(hasText(r.root, '{"app":"Royal Mail"}')).toBe(true);
    expect(hasText(r.root, '10:42')).toBe(true);
    expect(hasText(r.root, 'Woke Christmas parcels')).toBe(true);
    expect(hasText(r.root, 'Turned away')).toBe(true);
  });

  it('a row opens to the whole request as JSON, and copies it', async () => {
    vi.mocked(api.webhookRequests).mockResolvedValue(page([request('r1', '{"a":1}')]) as never);
    vi.mocked(api.webhookRequest).mockResolvedValue(
      request('r1', '{"a":1}', {
        outcome: 'rejected',
        rejected: { code: 'mismatch' },
        reached: [{ jobId: 'j1', status: 'ok' }],
      }) as never,
    );
    const r = renderRN(<RequestsTab address="a1" />);
    await flush();
    await actAsync(() => findHost(r.root, byTestId('wh-request-row')).props.onPress());
    await flush();
    expect(textOf(findHost(r.root, byTestId('wh-request-json')))).toBe('{\n  "a": 1\n}');
    expect(textOf(findHost(r.root, byTestId('wh-rejected')))).toBe('Turned away: mismatch');
    await actAsync(() => findHost(r.root, byTestId('wh-request-copy')).props.onPress());
    expect(__lastCopied()).toBe('{\n  "a": 1\n}');
    await actAsync(() => findHost(r.root, byTestId('wh-request-row')).props.onPress());
    expect(findAllHost(r.root, byTestId('wh-request-detail'))).toHaveLength(0);
  });

  it('says a request could not be read rather than showing nothing', async () => {
    vi.mocked(api.webhookRequests).mockResolvedValue(page([request('r1', 'x')]) as never);
    vi.mocked(api.webhookRequest).mockRejectedValue(new Error('gone'));
    const r = renderRN(<RequestsTab address="a1" />);
    await flush();
    await actAsync(() => findHost(r.root, byTestId('wh-request-row')).props.onPress());
    await flush();
    expect(hasText(r.root, 'gone')).toBe(true);
  });

  it('filters as you type and says how many of the log match', async () => {
    vi.useFakeTimers();
    vi.mocked(api.webhookRequests).mockImplementation((async (
      _a: string,
      q: { filter?: string; limit?: number } = {},
    ) =>
      q.filter
        ? page([request('r1', '{"app":"Royal Mail"}')], { total: 1 })
        : q.limit === 1
          ? page([request('r1', 'x')], { total: 1234 })
          : page([request('r1', 'x')], { total: 1234 })) as never);
    const r = renderRN(<RequestsTab address="a1" />);
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    findHost(r.root, byTestId('wh-filter')).props.onChangeText('payload.app = "Royal Mail"');
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(api.webhookRequests).toHaveBeenCalledWith(
      { address: 'a1' },
      {
        limit: 20,
        filter: 'payload.app = "Royal Mail"',
      },
    );
    expect(textOf(findHost(r.root, byTestId('wh-filter-count')))).toBe('1 of 1,234');
    findHost(r.root, byTestId('wh-filter')).props.onChangeText('');
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(findAllHost(r.root, byTestId('wh-filter-count'))).toHaveLength(0);
    vi.useRealTimers();
  });

  it('says a filter that does not parse, and that nothing matched', async () => {
    vi.mocked(api.webhookRequests).mockRejectedValue(new Error('400: bad filter'));
    const r = renderRN(<RequestsTab address="a1" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('wh-filter-error')))).toContain('bad filter');
    vi.mocked(api.webhookRequests).mockResolvedValue(page([]) as never);
    const r2 = renderRN(<RequestsTab address="a1" />);
    await flush();
    expect(hasText(r2.root, 'No requests yet')).toBe(true);
  });

  it('pages: Show more adds the next page, and a failure is said', async () => {
    vi.mocked(api.webhookRequests)
      .mockResolvedValueOnce(page([request('r1', 'one')], { nextCursor: 'c2' }) as never)
      .mockResolvedValueOnce(page([request('r2', 'two')]) as never);
    const r = renderRN(<RequestsTab address="a1" />);
    await flush();
    await actAsync(() => findHost(r.root, byTestId('wh-more')).props.onPress());
    await flush();
    expect(findAllHost(r.root, byTestId('wh-request-row'))).toHaveLength(2);
    expect(findAllHost(r.root, byTestId('wh-more'))).toHaveLength(0);
    vi.mocked(api.webhookRequests)
      .mockResolvedValueOnce(page([request('r1', 'one')], { nextCursor: 'c2' }) as never)
      .mockRejectedValueOnce(new Error('later'));
    const r2 = renderRN(<RequestsTab address="a1" />);
    await flush();
    await actAsync(() => findHost(r2.root, byTestId('wh-more')).props.onPress());
    await flush();
    expect(hasText(r2.root, 'later')).toBe(true);
  });
});

describe('SettingsTab', () => {
  it('shows the sender and URL, copies the URL, and keeps the secret hidden until shown', async () => {
    const r = renderRN(<SettingsTab address={addresses[0] as never} onChanged={() => {}} />);
    expect(textOf(findHost(r.root, byTestId('wh-sender')))).toBe('Bearer token');
    expect(textOf(findHost(r.root, byTestId('wh-url')))).toContain('/api/webhooks/a1');
    await actAsync(() => findHost(r.root, byTestId('wh-url-copy')).props.onPress());
    expect(__lastCopied()).toContain('/api/webhooks/a1');
    expect(textOf(findHost(r.root, byTestId('wh-secret')))).not.toContain('sekret');
    await actAsync(() => findHost(r.root, byTestId('wh-secret-show')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('wh-secret')))).toBe('sekret');
    await actAsync(() => findHost(r.root, byTestId('wh-secret-copy')).props.onPress());
    expect(__lastCopied()).toBe('sekret');
    await actAsync(() => findHost(r.root, byTestId('wh-secret-show')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('wh-secret')))).not.toContain('sekret');
  });

  it('rotates the secret, keeping the old one for the chosen time', async () => {
    vi.mocked(api.rotateSecret).mockResolvedValue({} as never);
    const onChanged = vi.fn();
    const r = renderRN(<SettingsTab address={addresses[0] as never} onChanged={onChanged} />);
    await actAsync(() => findHost(r.root, byTestId('wh-rotate')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('wh-rotate-keep-7d')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('wh-rotate-go')).props.onPress());
    await flush();
    expect(api.rotateSecret).toHaveBeenCalledWith('a1', '7d');
    expect(onChanged).toHaveBeenCalled();
    expect(findAllHost(r.root, byTestId('wh-rotate-panel'))).toHaveLength(0);
    expect(textOf(findHost(r.root, byTestId('wh-secret')))).toBe('sekret');
  });

  it('can cancel a rotation, and says when one fails', async () => {
    vi.mocked(api.rotateSecret).mockRejectedValue(new Error('refused'));
    const r = renderRN(<SettingsTab address={addresses[0] as never} onChanged={() => {}} />);
    await actAsync(() => findHost(r.root, byTestId('wh-rotate')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('wh-rotate-cancel')).props.onPress());
    expect(findAllHost(r.root, byTestId('wh-rotate-panel'))).toHaveLength(0);
    await actAsync(() => findHost(r.root, byTestId('wh-rotate')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('wh-rotate-go')).props.onPress());
    await flush();
    expect(textOf(findHost(r.root, byTestId('wh-error')))).toBe('refused');
  });

  it('ends the previous secret, and shows no secret for a webhook with no check', async () => {
    vi.mocked(api.endPreviousSecret).mockResolvedValue({});
    const withOld = address('a1', 'Phone', [], { previousSecret: { secret: 'old', until: 2e12 } });
    const r = renderRN(<SettingsTab address={withOld as never} onChanged={() => {}} />);
    expect(findAllHost(r.root, byTestId('wh-old-secret'))).toHaveLength(1);
    await actAsync(() => findHost(r.root, byTestId('wh-end-old')).props.onPress());
    expect(api.endPreviousSecret).toHaveBeenCalledWith('a1');
    const open = address('a3', 'Open', [], { check: { type: 'none' } });
    const r2 = renderRN(<SettingsTab address={open as never} onChanged={() => {}} />);
    expect(findAllHost(r2.root, byTestId('wh-secret'))).toHaveLength(0);
  });
});

describe('ListeningTab', () => {
  const job = (id: string, trigger: unknown, extra = {}) => ({
    id,
    name: id,
    enabled: true,
    trigger,
    action: { type: 'spawn' },
    ...extra,
  });
  it('picks the jobs on the webhook or on a group it is in', () => {
    const jobs = [
      job('direct', { type: 'webhook', address: 'a1' }),
      job('viaGroup', { type: 'webhook', group: 'g1' }),
      job('other', { type: 'webhook', address: 'a2' }),
      job('cron', { type: 'cron' }),
      job('old', { type: 'webhook', address: 'a1' }, { archived: true }),
    ];
    expect(listeners(jobs as never, { id: 'a1', groups: ['g1'] }).map((j) => j.id)).toEqual([
      'direct',
      'viaGroup',
    ]);
    expect(listeners(jobs as never, { id: 'a1' }).map((j) => j.id)).toEqual(['direct']);
  });

  it('lists them, opening a subscription’s chat and a job’s editor', async () => {
    listJobsSpy.mockResolvedValue({
      jobs: [
        job('plain', { type: 'webhook', address: 'a1' }, { enabled: false }),
        // An older server lists the subscription as a job too; it is not drawn twice.
        job('sub', { type: 'webhook', group: 'g1' }, { subscription: true }),
      ],
    });
    vi.mocked(api.listWebhookSubscriptions).mockResolvedValue({
      subscriptions: [
        {
          id: 'sub',
          description: 'Delivery updates',
          filter: null,
          group: { id: 'g1', name: 'Personal messages' },
          pending: false,
          chatId: 'c1',
        },
      ],
    });
    const r = renderRN(<ListeningTab address={addresses[0] as never} groups={groups as never} />);
    await flush();
    expect(hasText(r.root, 'Subscription · via Personal messages')).toBe(true);
    expect(hasText(r.root, 'Job · Off')).toBe(true);
    expect(findAllHost(r.root, byTestId('wh-listener-sub'))).toHaveLength(1);
    findHost(r.root, byTestId('wh-listener-sub')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
    findHost(r.root, byTestId('wh-listener-plain')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/settings/job-editor?id=plain');
  });

  it('says when nothing listens, and when it cannot tell', async () => {
    const r = renderRN(<ListeningTab address={addresses[0] as never} groups={[]} />);
    await flush();
    expect(hasText(r.root, 'Nothing is listening')).toBe(true);
    listJobsSpy.mockRejectedValue(new Error('offline'));
    clearDeviceCopies();
    const r2 = renderRN(<ListeningTab address={addresses[0] as never} groups={[]} />);
    await flush();
    expect(hasText(r2.root, 'offline')).toBe(true);
  });
});

describe('the webhook screen', () => {
  it('opens on the request log, and moves between Requests, Listening and Settings', async () => {
    __setLocalSearchParams({ id: 'a1' });
    vi.mocked(api.webhookRequests).mockResolvedValue({ requests: [], total: 0 } as never);
    const r = renderRN(<WebhookScreen />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('webhook-title')))).toBe('Phone');
    expect(hasText(r.root, 'No requests yet')).toBe(true);
    await actAsync(() => findHost(r.root, byTestId('webhook-tabs-listening')).props.onPress());
    await flush();
    expect(hasText(r.root, 'Nothing is listening')).toBe(true);
    await actAsync(() => findHost(r.root, byTestId('webhook-tabs-settings')).props.onPress());
    expect(findAllHost(r.root, byTestId('wh-settings'))).toHaveLength(1);
    findHost(r.root, byTestId('webhook-back')).props.onPress();
  });

  it('says a webhook that is gone, or a load that failed', async () => {
    __setLocalSearchParams({ id: 'missing' });
    let r = renderRN(<WebhookScreen />);
    await flush();
    expect(hasText(r.root, 'This webhook no longer exists.')).toBe(true);
    vi.mocked(api.listAddresses).mockRejectedValue(new Error('offline'));
    r = renderRN(<WebhookScreen />);
    await flush();
    expect(hasText(r.root, 'offline')).toBe(true);
  });

  it('re-reads the webhook after the secret is rotated', async () => {
    __setLocalSearchParams({ id: 'a1' });
    vi.mocked(api.rotateSecret).mockResolvedValue({} as never);
    vi.mocked(api.webhookRequests).mockResolvedValue({ requests: [], total: 0 } as never);
    const r = renderRN(<WebhookScreen />);
    await flush();
    await actAsync(() => findHost(r.root, byTestId('webhook-tabs-settings')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('wh-rotate')).props.onPress());
    await actAsync(() => findHost(r.root, byTestId('wh-rotate-go')).props.onPress());
    await flush();
    expect(api.listAddresses).toHaveBeenCalledTimes(2);
  });
});

describe('a chat’s subscriptions', () => {
  const sub = (id: string, extra = {}) => ({
    id,
    description: 'Delivery updates from Royal Mail',
    filter: 'payload.app = "Royal Mail"' as string | null,
    webhook: { id: 'a1', name: 'Phone' },
    pending: false,
    chatId: 'c1',
    ...extra,
  });
  const serve = (...subscriptions: ReturnType<typeof sub>[]) =>
    vi.mocked(api.listWebhookSubscriptions).mockResolvedValue({ subscriptions } as never);

  it('names each by the webhook or group it listens on, and only this chat’s', () => {
    const rows = [
      sub('s1'),
      sub('s2', {
        webhook: undefined,
        group: { id: 'g1', name: 'Personal messages' },
        pending: true,
        filter: null,
      }),
      sub('s3', { chatId: 'other' }),
    ];
    const subs = subscriptionsOf('c1', rows as never);
    expect(subs.map((s) => [s.jobId, s.targetWords, s.pending, s.filter])).toEqual([
      ['s1', 'Phone webhook', false, 'payload.app = "Royal Mail"'],
      ['s2', 'Personal messages webhooks', true, null],
    ]);
  });

  it('draws the Subscribed row with its line, and a funnel that shows the filter', async () => {
    serve(sub('s1'));
    const r = renderRN(<SubscribedRows chatId="c1" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('subscribed-line')))).toBe(
      'Delivery updates from Royal Mail',
    );
    expect(hasText(r.root, 'Subscribed')).toBe(true);
    expect(findAllHost(r.root, byTestId('subscribed-filter-text'))).toHaveLength(0);
    await actAsync(() => findHost(r.root, byTestId('subscribed-filter')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('subscribed-filter-text')))).toBe(
      'payload.app = "Royal Mail"',
    );
  });

  it('shows no row for a chat with none, nor for one not allowed yet', async () => {
    serve(sub('s1', { pending: true }));
    const r = renderRN(<SubscribedRows chatId="c1" />);
    await flush();
    expect(findAllHost(r.root, byTestId('subscribed'))).toHaveLength(0);
  });

  it('keeps reading them while the chat is open', async () => {
    vi.useFakeTimers();
    serve();
    const r = renderRN(<SubscribedRows chatId="c1" />);
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(api.listWebhookSubscriptions).toHaveBeenCalledTimes(2);
    r.unmount();
    vi.useRealTimers();
  });

  it('asks above the composer for one not allowed yet, and Allow turns it into a row', async () => {
    const waiting = sub('s1', {
      pending: true,
      webhook: undefined,
      group: { id: 'g1', name: 'Personal messages' },
    });
    serve(waiting);
    vi.mocked(api.answerWebhookSubscription).mockImplementation((async () => {
      serve({ ...waiting, pending: false });
      return { state: 'allowed' };
    }) as never);
    const rows = renderRN(<SubscribedRows chatId="c1" />);
    const card = renderRN(<SubscriptionAskCards chatId="c1" />);
    await flush();
    expect(hasText(card.root, 'Personal messages')).toBe(true);
    expect(hasText(card.root, ' webhooks for Delivery updates from Royal Mail?')).toBe(true);
    expect(hasText(card.root, 'Refuse')).toBe(true);
    await actAsync(() =>
      findHost(card.root, byTestId('webhook-subscription-allow')).props.onPress(),
    );
    await flush();
    expect(api.answerWebhookSubscription).toHaveBeenCalledWith('s1', 'allow');
    expect(findAllHost(card.root, byTestId('webhook-subscription-card'))).toHaveLength(0);
    expect(findAllHost(rows.root, byTestId('subscribed-row'))).toHaveLength(1);
  });

  it('Refuse sends the deny, and an answer that fails is said on the card', async () => {
    serve(sub('s1', { pending: true }));
    vi.mocked(api.answerWebhookSubscription).mockRejectedValue(new Error('not allowed'));
    const rows = renderRN(<SubscribedRows chatId="c1" />);
    const card = renderRN(<SubscriptionAskCards chatId="c1" />);
    await flush();
    expect(hasText(card.root, 'Phone')).toBe(true);
    expect(hasText(card.root, ' webhook for Delivery updates from Royal Mail?')).toBe(true);
    await actAsync(() =>
      findHost(card.root, byTestId('webhook-subscription-deny')).props.onPress(),
    );
    await flush();
    expect(api.answerWebhookSubscription).toHaveBeenCalledWith('s1', 'deny');
    expect(textOf(findHost(card.root, byTestId('webhook-subscription-error')))).toBe('not allowed');
    rows.unmount();
  });

  it('keeps what it last knew and records a failed read', async () => {
    vi.mocked(api.listWebhookSubscriptions).mockRejectedValue(new Error('offline'));
    await useSubscriptionsStore.getState().load('c1');
    expect(useSubscriptionsStore.getState().error).toBe('offline');
  });
});
