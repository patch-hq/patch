// Tells the user once when a host's update is stuck (spec/09 § A host's update
// is stuck). The host decides when an update counts as stuck and reports it on
// `host.host`; this turns the report into one bell entry and one notification,
// and forgets it when the host reports it is no longer stuck so a later
// recurrence is told again.

import {
  describeStuckUpdate,
  updateStatusOf,
  type HostInfoEvent,
  type NotifyEvent,
  type WireEvent,
} from '@patch/wire';
import type { NotificationLog } from './notifications/log.js';

/** The reserved `chatId` a host-health notification carries; it is not a chat. */
export const HOST_HEALTH_NOTIFY_CHAT_ID = 'host-health';

export interface HostUpdateStuckNotifierDeps {
  log: NotificationLog;
  /** Raise the notification through the router. */
  notify: (event: NotifyEvent) => void;
  /** The name the user gave the host, which wins over what the host calls itself. */
  hostName: (hostId: string) => string | undefined;
}

export class HostUpdateStuckNotifier {
  /** What each host has been told about, so a repeated report says nothing more. */
  private readonly told = new Map<string, string>();
  /** Hosts whose first report this server run has been read. */
  private readonly seen = new Set<string>();

  constructor(private readonly deps: HostUpdateStuckNotifierDeps) {}

  observe(event: WireEvent): void {
    if (event.type !== 'host.host') return;
    const firstSight = !this.seen.has(event.hostId);
    this.seen.add(event.hostId);
    this.report(event, firstSight);
  }

  private report(host: HostInfoEvent, firstSight: boolean): void {
    const status = updateStatusOf(host);
    const named = { ...host, hostName: this.deps.hostName(host.hostId) ?? host.hostName };
    const message = status?.stuck ? describeStuckUpdate(named) : undefined;
    if (!status || message === undefined) {
      this.told.delete(host.hostId);
      return;
    }
    const key = `${status.outcome?.code ?? ''}|${status.wanted ?? ''}|${status.outcome?.message ?? ''}|${host.hostVersion}`;
    if (this.told.get(host.hostId) === key) return;
    this.told.set(host.hostId, key);
    // After a server restart the host reports the same stuck update again: the bell
    // already says it, so it is not announced a second time.
    if (firstSight && this.deps.log.hasHostMessage(host.hostId, message)) return;
    this.deps.log.add({ hostId: host.hostId, message, importance: 'normal' });
    this.deps.notify({
      type: 'notify',
      chatId: HOST_HEALTH_NOTIFY_CHAT_ID,
      kind: 'host-health',
      hostId: host.hostId,
      message,
      priority: 'normal',
      needsYou: true,
    });
  }
}
