// A chat's subscriptions as records of their own (spec/08 § Subscriptions): where they are kept,
// what ends them, how a request reaches the chat, and how they still look to older hosts and apps.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobStore } from '../src/jobs/store.js';
import { withSubscriptionJobs } from '../src/jobs/legacy-subscription-jobs.js';
import { SubscriptionDelivery } from '../src/jobs/webhook/delivery.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const logger = pino({ level: 'silent' });

describe('subscriptions', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-subs-'));
    mkdirSync(join(dir, 'jobs'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  const open = (now = () => Date.now()) =>
    new JobStore({ dataDir: dir, logger, watch: false, nowMs: now });
  const hook = (store: JobStore) =>
    store.createStandaloneAddress({
      id: 'a1',
      name: 'Phone',
      check: { type: 'token', from: { in: 'header', name: 'authorization' } },
    });
  const subscribe = (store: JobStore, chatId = 'c1', expiresAt?: number) =>
    store.subscribe(
      chatId,
      { type: 'webhook', address: 'a1' },
      { filter: null, line: 'Parcels', expiresAt },
    );

  it('keeps a subscription across a restart', () => {
    const store = open();
    hook(store);
    const sub = subscribe(store);
    store.subscriptions.close();
    expect(open().subscriptions.get(sub.id)).toMatchObject({
      chatId: 'c1',
      line: 'Parcels',
      address: 'a1',
    });
  });

  it('ends with its chat, and only that chat’s', () => {
    const store = open();
    hook(store);
    const [ended, other] = [subscribe(store, 'c1'), subscribe(store, 'c2')];
    store.subscriptions.chatEnded('c1', 'archived');
    expect(store.subscriptions.get(ended.id)).toBeUndefined();
    expect(store.subscriptions.get(other.id)).toBeDefined();
  });

  it('says which chat gained or lost one, however it ended, and nothing of a delivery', () => {
    vi.useFakeTimers();
    const store = open();
    hook(store);
    const moved: string[] = [];
    store.subscriptions.onMoved((chatId) => moved.push(chatId));
    const sub = subscribe(store, 'c1');
    store.subscriptions.spend(sub.id);
    expect(moved).toEqual(['c1']);
    store.unsubscribe(sub.id);
    subscribe(store, 'c2', Date.now() + 1000);
    vi.advanceTimersByTime(2000);
    expect(moved).toEqual(['c1', 'c1', 'c2', 'c2']);
  });

  it('ends at its end time without anything polling for it', () => {
    vi.useFakeTimers();
    const store = open();
    hook(store);
    const watch = subscribe(store, 'c1', Date.now() + 60_000);
    vi.advanceTimersByTime(59_000);
    expect(store.subscriptions.get(watch.id)).toBeDefined();
    vi.advanceTimersByTime(2_000);
    expect(store.subscriptions.get(watch.id)).toBeUndefined();
  });

  it('counts as a listener: an address made for it goes with it, and one made on its own stays', () => {
    const store = open();
    hook(store);
    const own = store.subscribe(
      'c1',
      { type: 'webhook', check: { type: 'none' }, addressName: 'Made for it' } as never,
      { filter: null, line: 'x' },
    );
    expect(store.getAddress(own.address as string)?.jobCount).toBe(1);
    store.unsubscribe(own.id);
    expect(store.getAddress(own.address as string)).toBeNull();
    const kept = subscribe(store);
    store.unsubscribe(kept.id);
    expect(store.getAddress('a1')).not.toBeNull();
  });

  it('gives a chat no more than 20 watches with an address of their own, until one ends', () => {
    const store = open();
    hook(store);
    const jobs = withSubscriptionJobs(store);
    const watch = (chatId: string) =>
      jobs.create({
        name: 'Watch',
        trigger: { type: 'webhook', check: { type: 'none' } },
        action: { type: 'message', chatId, prompt: 'Watch', includePayload: true },
        ownerChatId: chatId,
      } as never);
    const made = Array.from({ length: 20 }, () => watch('c1').id);
    const addresses = store.listAddresses().length;
    expect(() => watch('c1')).toThrow('This chat already has 20 webhook watches');
    expect(store.listAddresses()).toHaveLength(addresses);
    // One on a webhook that is there opens nothing new, and another chat has its own 20.
    expect(subscribe(store, 'c1').address).toBe('a1');
    expect(watch('c2').ownerChatId).toBe('c2');
    jobs.delete(made[0]!);
    expect(() => watch('c1')).toThrow();
    jobs.delete(made[1]!);
    expect(watch('c1').ownerChatId).toBe('c1');
  });

  it('still shows older hosts and apps a subscription as a job, and takes their writes', () => {
    const store = open();
    hook(store);
    const jobs = withSubscriptionJobs(store);
    const made = jobs.create({
      name: 'Watch',
      trigger: { type: 'webhook', address: 'a1' },
      action: { type: 'message', chatId: 'c1', prompt: 'Watch', includePayload: true },
      ownerChatId: 'c1',
    } as never);
    expect(store.list()).toEqual([]);
    expect(jobs.list()).toMatchObject([
      { id: made.id, ownerChatId: 'c1', subscription: true, enabled: true },
    ]);
    expect(jobs.patch(made.id, { name: 'Renamed' } as never).name).toBe('Renamed');
    expect(store.subscriptions.get(made.id)?.line).toBe('Renamed');
    expect(jobs.delete(made.id)).toBe(true);
    expect(jobs.get(made.id)).toBeNull();
  });
});

describe('delivering to a subscribed chat', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-delivery-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const sub = {
    id: 's1',
    chatId: 'c1',
    address: 'a1',
    filter: null,
    line: 'Parcels',
    createdAt: 1,
  };
  function setup(chatHost: string | null = 'd1') {
    const link = new InProcessHostLink();
    const delivery = new SubscriptionDelivery({
      hostLink: link,
      logger,
      chatHost: async () => chatHost,
    });
    const inputs = () => link.sent.filter((s) => s.event.type === 'chat.input');
    return { link, delivery, inputs };
  }

  it('sends the chat one input carrying the request as a typed source, and nothing else', async () => {
    const { delivery, inputs } = setup();
    expect(
      await delivery.deliver(sub, { payload: { n: 1 }, webhook: { id: 'a1', name: 'Phone' } }),
    ).toBe('sent');
    expect(inputs()).toHaveLength(1);
    expect(inputs()[0]?.event).toMatchObject({
      type: 'chat.input',
      chatId: 'c1',
      message: 'Parcels',
      source: { kind: 'job', jobId: 's1', name: 'Parcels', event: { payload: { n: 1 } } },
    });
    expect(inputs()[0]?.event).not.toHaveProperty('source.autonomy');
  });

  it('hands an input for a host that is away to the message queue, which holds it, and says so', async () => {
    const { link, delivery, inputs } = setup();
    link.setStatus('offline');
    expect(await delivery.deliver(sub, { payload: {} })).toBe('buffered');
    expect(inputs()).toHaveLength(1);
  });

  it('says so when no host knows the chat, rather than dropping it quietly', async () => {
    const { delivery, inputs } = setup(null);
    expect(await delivery.deliver(sub, { payload: {} })).toBe('undeliverable');
    expect(inputs()).toHaveLength(0);
  });
});
