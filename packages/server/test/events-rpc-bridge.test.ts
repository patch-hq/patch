import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { attachEventsRpcBridge } from '../src/events-rpc-bridge.js';

function setup() {
  const link = new InProcessHostLink();
  link.addOnlineHost('host-1');
  let tap: (e: WireEvent) => void = () => {};
  const detach = attachEventsRpcBridge({
    link,
    onBroadcast: (t) => {
      tap = t;
      return () => {};
    },
    logger: pino({ enabled: false }),
  });
  const relayed = () => link.sent.filter((s) => s.event.type === 'patch.events.event');
  return { link, publish: (e: WireEvent) => tap(e), relayed, detach };
}
const msg = { type: 'host.online', hostId: 'h' } as unknown as WireEvent;

describe('events rpc bridge', () => {
  it('relays only to a subscribed host, only log event types, until unsubscribed', async () => {
    const { link, publish, relayed } = setup();
    publish(msg);
    expect(relayed()).toHaveLength(0);

    await link.emit(
      { type: 'patch.events.subscribe', subscriptionId: 's1' } as WireEvent,
      'host-1',
    );
    publish(msg);
    publish({ type: 'settings.changed' } as unknown as WireEvent);
    expect(relayed()).toHaveLength(1);
    expect(relayed()[0]).toMatchObject({
      hostId: 'host-1',
      event: { subscriptionId: 's1', event: { type: 'host.online' } },
    });

    await link.emit(
      { type: 'patch.events.unsubscribe', subscriptionId: 's1' } as WireEvent,
      'host-1',
    );
    publish(msg);
    expect(relayed()).toHaveLength(1);
  });

  it('forgets a host whose link drops', async () => {
    const { link, publish, relayed } = setup();
    await link.emit(
      { type: 'patch.events.subscribe', subscriptionId: 's1' } as WireEvent,
      'host-1',
    );
    link.dropOnlineHost('host-1');
    link.addOnlineHost('host-1');
    publish(msg);
    expect(relayed()).toHaveLength(0);
  });

  it('shows a host every chat of the account, whichever host it is on', async () => {
    const { link, publish, relayed } = setup();
    await link.emit(
      { type: 'patch.events.subscribe', subscriptionId: 's1' } as WireEvent,
      'host-1',
    );
    for (const e of [
      { type: 'chat.message', chatId: 'own-1' },
      { type: 'chat.message', chatId: 'other-1' },
      { type: 'chat.state', chatId: 'c', hostId: 'host-1' },
      { type: 'chat.state', chatId: 'c', hostId: 'host-2' },
      { type: 'notify' },
    ]) {
      publish(e as unknown as WireEvent);
    }
    expect(relayed().map((r) => (r.event as unknown as { event: unknown }).event)).toEqual([
      { type: 'chat.message', chatId: 'own-1' },
      { type: 'chat.message', chatId: 'other-1' },
      { type: 'chat.state', chatId: 'c', hostId: 'host-1' },
      { type: 'chat.state', chatId: 'c', hostId: 'host-2' },
      { type: 'notify' },
    ]);
  });
});
