import type {
  AuthOkHost,
  ClaudeSettingsListEvent,
  FoldersListEvent,
  HostAccountEvent,
  HostInfoEvent,
  WireEvent,
} from '@patch/wire';
import type { SurfaceConnections } from '../areas/connections.js';
import type { HostLink } from '../host-link.js';
import type { Registry } from '../registry.js';

export interface HostReportsDeps {
  registry: Pick<Registry, 'listedHostIds' | 'managerHostId' | 'hostName' | 'markHostReported'>;
  hostLink: Pick<HostLink, 'onlineHostIds' | 'isOnline'>;
  connections: Pick<SurfaceConnections, 'sendToAll'>;
}

/**
 * What each host last said about itself. A host reports on link auth and on
 * change, so a surface that connects later is told from this cache in its
 * greeting. It is also the one place that answers which hosts exist.
 */
export class HostReports {
  private readonly hostInfo = new Map<string, HostInfoEvent>();
  /** Per (hostId, backendId): a host can be signed in on one backend and out on another. */
  private readonly accounts = new Map<string, Map<string, HostAccountEvent>>();
  private readonly lastSeenAt = new Map<string, number>();
  private readonly folders = new Map<string, FoldersListEvent>();
  private readonly claudeSettings = new Map<string, ClaudeSettingsListEvent>();

  constructor(private readonly deps: HostReportsDeps) {}

  /** The registry's hosts plus any linked one it has no record of, in dev and test bring-ups. */
  registeredHostIds(): string[] {
    const ids = this.deps.registry.listedHostIds();
    for (const linked of this.deps.hostLink.onlineHostIds()) {
      if (!ids.includes(linked)) ids.push(linked);
    }
    return ids;
  }

  /** The registry's explicit choice, else the first registered host. */
  private managerHostId(): string | null {
    return this.deps.registry.managerHostId() ?? this.registeredHostIds()[0] ?? null;
  }

  /** The name and the Manager flag belong to the registry, not to what the host reports. */
  private withServerOwnedFields(event: HostInfoEvent): HostInfoEvent {
    const name = this.deps.registry.hostName(event.hostId);
    return {
      ...event,
      ...(name !== undefined ? { hostName: name } : {}),
      runsManager: this.managerHostId() === event.hostId,
    };
  }

  /**
   * Every registered host with its presence and cached reports. A host that
   * has never spoken gets `host: null` and no accounts.
   */
  roster(): AuthOkHost[] {
    return this.registeredHostIds().map((hostId) => {
      const cachedRaw = this.hostInfo.get(hostId);
      const cached = cachedRaw ? this.withServerOwnedFields(cachedRaw) : undefined;
      const { type: _envelope, ...host } = cached ?? { type: 'host.host' as const };
      void _envelope;
      const accounts = [...(this.accounts.get(hostId)?.values() ?? [])].map((a) => {
        const { type: _accountEnvelope, ...rest } = a;
        void _accountEnvelope;
        return rest;
      });
      return {
        hostId,
        online: this.deps.hostLink.isOnline(hostId),
        lastSeenAt: this.lastSeenAt.get(hostId) ?? null,
        host: cached ? (host as Omit<HostInfoEvent, 'type'>) : null,
        registeredName: this.deps.registry.hostName(hostId) ?? null,
        accounts: accounts as Omit<HostAccountEvent, 'type'>[],
      };
    });
  }

  /** Cache a host's self-description; returns what surfaces are shown. */
  noteHost(event: HostInfoEvent): HostInfoEvent {
    this.hostInfo.set(event.hostId, event);
    this.deps.registry.markHostReported(event.hostId);
    this.lastSeenAt.set(event.hostId, Date.now());
    return this.withServerOwnedFields(event);
  }

  noteAccount(event: HostAccountEvent): void {
    let perBackend = this.accounts.get(event.hostId);
    if (!perBackend) {
      perBackend = new Map();
      this.accounts.set(event.hostId, perBackend);
    }
    perBackend.set(event.backendId, event);
  }

  /** `folders.updated` carries the complete list, so it supersedes `folders.list`. */
  noteFolders(event: FoldersListEvent | Extract<WireEvent, { type: 'folders.updated' }>): void {
    this.folders.set(event.hostId, {
      type: 'folders.list',
      hostId: event.hostId,
      roots: event.roots,
      recent: event.recent,
    });
  }

  noteClaudeSettings(
    event: ClaudeSettingsListEvent | Extract<WireEvent, { type: 'claude_settings.updated' }>,
  ): void {
    this.claudeSettings.set(event.hostId, {
      type: 'claude_settings.list',
      hostId: event.hostId,
      settingsJson: event.settingsJson,
      memories: event.memories,
    });
  }

  noteSeen(hostId: string): void {
    this.lastSeenAt.set(hostId, Date.now());
  }

  foldersOf(hostId: string): FoldersListEvent | undefined {
    return this.folders.get(hostId);
  }

  claudeSettingsFor(hostId: string): ClaudeSettingsListEvent | undefined {
    return this.claudeSettings.get(hostId);
  }

  accountReport(hostId: string, backendId: string): HostAccountEvent | undefined {
    return this.accounts.get(hostId)?.get(backendId);
  }

  /** The registered name, else what the host calls itself. */
  nameOf(hostId: string): string | undefined {
    return this.deps.registry.hostName(hostId) ?? this.hostInfo.get(hostId)?.hostName;
  }

  audioRelayHost(hostId: string): string | undefined {
    return this.hostInfo.get(hostId)?.audioRelayHost;
  }

  offeredComponents(hostId: string): string[] | undefined {
    return this.hostInfo.get(hostId)?.components.map((c) => c.id);
  }

  takesScriptPayload(hostId: string): boolean {
    return this.hostInfo.get(hostId)?.scriptPayload === true;
  }

  hostAcpLogin(hostId: string): boolean {
    return this.hostInfo.get(hostId)?.acpLogin === true;
  }

  /** Undefined until the host has described itself. */
  hostManagerFinished(hostId: string): boolean | undefined {
    const report = this.hostInfo.get(hostId);
    return report === undefined ? undefined : report.managerFinished === true;
  }

  hostManagerClear(hostId: string): boolean {
    return this.hostInfo.get(hostId)?.managerClear === true;
  }

  /** Forget a removed host, so no later greeting replays it. */
  forget(hostId: string): void {
    this.hostInfo.delete(hostId);
    this.accounts.delete(hostId);
    this.lastSeenAt.delete(hostId);
    this.folders.delete(hostId);
    this.claudeSettings.delete(hostId);
  }

  /** Tell every surface a host's self-description after a server-owned field of it changed. */
  republish(hostId: string): void {
    const cached = this.hostInfo.get(hostId);
    if (!cached) return;
    this.deps.connections.sendToAll(this.withServerOwnedFields(cached));
  }

  republishAll(): void {
    for (const hostId of this.registeredHostIds()) this.republish(hostId);
  }
}
