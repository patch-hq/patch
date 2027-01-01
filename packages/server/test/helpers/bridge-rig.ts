import pino from 'pino';
import { vi } from 'vitest';
import { HOST_CALLER_ID, type SensitiveActionsMode, type WireEvent } from '@patch/wire';
import { createActivityReader } from '../../src/activity.js';
import { registerCrossHostBridge } from '../../src/cross-host.js';
import type { Store } from '../../src/store.js';
import type { HostLink } from '../../src/host-link.js';
import type { Registry } from '../../src/registry.js';
import { permissionsRig } from './permissions-rig.js';

/** The cross-host bridge over `deps`, with a host that asks and a record of what it was answered. */
export function bridge(
  deps: { store: Pick<Store, 'roster' | 'search' | 'records'> },
  mode: SensitiveActionsMode = 'always',
) {
  const sent: Array<{ hostId: string; event: WireEvent }> = [];
  let handler: ((e: WireEvent, from: string | null) => unknown) | undefined;
  const hostLink = {
    sendTo: (hostId: string, _s: string, event: WireEvent) => sent.push({ hostId, event }),
    isOnline: () => true,
    onHostStatus: () => () => {},
    onEvent: (h: typeof handler) => {
      handler = h;
      return () => undefined;
    },
  } as unknown as HostLink;
  registerCrossHostBridge({
    logger: pino({ level: 'silent' }),
    hostLink,
    registry: { isRegisteredHost: () => true } as unknown as Registry,
    store: deps.store,
    appItems: { waitingPosts: () => [] },
    subscriptions: { ofChat: () => [] },
    records: deps.store.records,
    chatState: { open: (chatId: string) => deps.store.roster.get(chatId) },
    activity: createActivityReader({ records: deps.store.records, roster: deps.store.roster }),
    permissions: permissionsRig((id) => deps.store.roster.get(id), mode).permissions,
  } as never);
  return {
    sent,
    /** Delivers the request and resolves with the one response it is answered with. */
    ask: async (event: Record<string, unknown>) => {
      await handler?.({ sourceChatId: HOST_CALLER_ID, ...event } as WireEvent, 'host-a');
      await vi.waitFor(() => {
        if (sent.length === 0) throw new Error('no answer yet');
      });
      return sent[0]!.event;
    },
  };
}
