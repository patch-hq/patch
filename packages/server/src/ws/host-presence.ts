import { type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { SurfaceConnections } from '../areas/connections.js';
import type { ChatState } from '../chat-state.js';
import {
  HostAway,
  type HostAwayKind,
  type HostAwayTimers,
  type HostRestartReason,
} from '../host-away.js';
import type { HostLink } from '../host-link.js';
import type { Registry } from '../registry.js';
import type { CallRelay } from './call-relay.js';
import type { AwayHost } from '../chat-status.js';
import { OUTAGE_RELEVANCE_MS } from '../host-group.js';
import type { ChatStateRelay } from './chat-state.js';
import type { ChatHistory } from './history.js';
import type { HostReports } from './host-reports.js';
import type { TerminalRoutes } from './terminal-routes.js';

/** A stop sent to a host that answered nothing for this long is not reported as lost. */
const UNANSWERED_REQUEST_WINDOW_MS = 60_000;
const UNANSWERED_REQUESTS_KEPT = 50;

export interface HostPresenceDeps {
  logger: Logger;
  registry: Pick<Registry, 'hostLabel'>;
  hostLink: Pick<HostLink, 'isOnline' | 'onlineHostIds' | 'onHostStatus' | 'sendTo'>;
  chatState: Pick<
    ChatState,
    'connect' | 'midTurnChatIds' | 'chatsTouchedByOutage' | 'hostAwayChanged'
  >;
  connections: Pick<SurfaceConnections, 'sendToAll' | 'sendToSurface'>;
  reports: Pick<HostReports, 'registeredHostIds' | 'noteSeen' | 'nameOf'>;
  terminals: Pick<TerminalRoutes, 'armLossTimer' | 'hostReturned' | 'forgetSearchesOn'>;
  history: Pick<ChatHistory, 'forgetRunningOn'>;
  chatRelay: Pick<ChatStateRelay, 'broadcast'>;
  calls: Pick<CallRelay, 'hostDown'>;
  /** Timings of a host going away and returning (tests shorten them). */
  hostAway?: Partial<HostAwayTimers>;
  /** Why a host that is down went down (`describeHostOffline`), if known. */
  hostOfflineReason?: (hostId: string) => string | undefined;
  /** Told of each chat forced to `errored` by a host-link loss (chat completion notifier). */
  onChatLinkLost?: (chatId: string) => void;
}

/** A stop or queue operation handed to a host that has not answered since. */
interface UnansweredRequest {
  surfaceId: string;
  chatId: string;
  at: number;
}

/**
 * What a host going away and coming back means for everything else: who is
 * told, which chats read offline, and what dies with the host.
 */
export class HostPresence {
  private readonly away: HostAway;
  /** The chats a host's outage touched, which the host is told of when it is back. */
  private readonly outageChats = new Map<string, Set<string>>();
  /** Hosts whose socket is being replaced by a new one right now. */
  private readonly replacing = new Set<string>();
  /**
   * Stops and queue operations sent to a host that nothing has answered: a host
   * that speaks afterwards got them; one found away without having spoken may not
   * have, and each sender is told (spec/12 § Host offline).
   */
  private readonly unanswered = new Map<string, UnansweredRequest[]>();
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly deps: HostPresenceDeps) {
    this.away = new HostAway({
      timers: deps.hostAway,
      isLinkUp: (hostId) => deps.hostLink.isOnline(hostId),
      hostIds: () => deps.reports.registeredHostIds(),
      announce: (hostId, status, reason) => this.announce(hostId, status, reason),
      lost: (hostId) => this.resolveLost(hostId),
      away: (hostId, kind) =>
        void this.markChatsAway(hostId, kind, this.awayNow(hostId)).catch((err) =>
          deps.logger.error({ err, hostId }, 'host presence: could not mark the host chats away'),
        ),
    });
  }

  /** How the host stands now, as a chat's status reads it. */
  private awayNow(hostId: string): AwayHost | null {
    const away = this.away.awayOf(hostId);
    return away && { ...away, hostName: this.deps.registry.hostLabel(hostId) };
  }

  start(): void {
    const { deps } = this;
    deps.chatState.connect({ awayOf: (hostId) => this.awayNow(hostId) });
    this.away.start();
    this.unsubscribe = deps.hostLink.onHostStatus((hostId, status) => {
      if (status === 'online') {
        deps.reports.noteSeen(hostId);
        deps.terminals.hostReturned(hostId);
      }
      if (status === 'offline') deps.calls.hostDown(hostId);
      // A new process taking over the same hostId (its predecessor's socket never
      // closed) is a restart, so the old process's turns resolve now.
      this.away.linkChanged(hostId, status, this.replacing.has(hostId));
    });
  }

  stop(): void {
    this.away.stop();
    this.unsubscribe?.();
  }

  /** Run something that drops or replaces a host's socket so its offline is announced at once. */
  whileReplacing<T>(hostId: string, fn: () => T): T {
    this.replacing.add(hostId);
    try {
      return fn();
    } finally {
      this.replacing.delete(hostId);
    }
  }

  restarting(hostId: string, reason?: HostRestartReason): void {
    this.away.announceRestart(hostId, reason);
  }

  offlineEvent(hostId: string, said?: string): WireEvent {
    const reason = said ?? this.deps.hostOfflineReason?.(hostId);
    return { type: 'host.offline', hostId, ...(reason !== undefined ? { reason } : {}) };
  }

  noteUnanswered(hostId: string, surfaceId: string, chatId: string): void {
    const list = this.unanswered.get(hostId) ?? [];
    list.push({ surfaceId, chatId, at: Date.now() });
    if (list.length > UNANSWERED_REQUESTS_KEPT) list.shift();
    this.unanswered.set(hostId, list);
  }

  /** The host spoke: whatever was sent before this reached a live socket. */
  heardFrom(hostId: string): void {
    this.unanswered.delete(hostId);
  }

  /** Tell every surface and host a host's status changed. */
  announce(hostId: string, status: 'online' | 'offline', reason?: string): void {
    const { deps } = this;
    const event =
      status === 'online'
        ? ({ type: 'host.online', hostId } as const)
        : this.offlineEvent(hostId, reason);
    deps.connections.sendToAll(event);
    // An agent's cross-chat call naming a down host has to fail inside the turn
    // (spec/03 § Cross-chat tools), so the other hosts must know without asking.
    for (const otherId of deps.hostLink.onlineHostIds()) {
      if (otherId !== hostId) deps.hostLink.sendTo(otherId, 'presence', event);
    }
  }

  /** The host's link is gone, announced restart or not: resolve what died with it. */
  resolveLost(hostId: string): void {
    const { deps } = this;
    deps.history.forgetRunningOn(hostId);
    this.reportUnanswered(hostId);
    deps.terminals.armLossTimer(hostId);
    deps.terminals.forgetSearchesOn(hostId);
  }

  private reportUnanswered(hostId: string): void {
    const list = this.unanswered.get(hostId) ?? [];
    this.unanswered.delete(hostId);
    const cutoff = Date.now() - UNANSWERED_REQUEST_WINDOW_MS;
    for (const sent of list) {
      if (sent.at < cutoff) continue;
      this.deps.connections.sendToSurface(sent.surfaceId, {
        type: 'chat.error',
        chatId: sent.chatId,
        error: {
          code: 'daemon_unavailable',
          message:
            "This chat's host stopped answering, so your last stop or change may not have reached it. Check the chat and try again.",
        },
      });
    }
  }

  /** The chats of an away host read Host restarting or Host offline (spec/12 § Chat status). */
  private async markChatsAway(
    hostId: string,
    kind: HostAwayKind,
    away: AwayHost | null,
  ): Promise<void> {
    const { deps } = this;
    if (kind === 'restarting') {
      for (const event of await deps.chatState.hostAwayChanged(hostId, away))
        deps.chatRelay.broadcast(event);
      return;
    }
    const midTurn = deps.chatState.midTurnChatIds(hostId);
    for (const chatId of midTurn) deps.onChatLinkLost?.(chatId);
    const touched = this.outageChats.get(hostId) ?? new Set<string>();
    this.outageChats.set(hostId, touched);
    for (const chatId of await deps.chatState.chatsTouchedByOutage(
      hostId,
      Date.now() - OUTAGE_RELEVANCE_MS,
    )) {
      touched.add(chatId);
    }
    const changed = await deps.chatState.hostAwayChanged(hostId, away);
    for (const event of changed) deps.chatRelay.broadcast(event);
    if (changed.length > 0) {
      deps.logger.warn(
        { hostId, chats: changed.length, midTurn },
        'host went silent; its chats read host offline',
      );
    }
  }

  /**
   * The host is back and has stated everything it holds: each chat its outage
   * touched gets one quiet line in its record saying how long it was gone. The
   * host writes it, as it writes every entry of the record.
   */
  recordReturn(hostId: string): void {
    const span = this.away.takeReturn(hostId);
    const chats = this.outageChats.get(hostId);
    this.outageChats.delete(hostId);
    if (!span || !chats) return;
    const hostName = this.deps.reports.nameOf(hostId);
    if (!hostName) {
      this.deps.logger.error(
        { hostId },
        'host was offline: the host has no name, line not written',
      );
      return;
    }
    for (const chatId of chats) {
      this.deps.hostLink.sendTo(hostId, 'server', {
        type: 'chat.host_offline_span',
        chatId,
        hostName,
        from: span.from,
        to: span.to,
      });
    }
  }
}
