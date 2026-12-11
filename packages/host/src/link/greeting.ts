import type { AuthOkEvent, CallRecord, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { Daemon } from '../chatRunner.js';
import type { FolderRegistry } from '../folders.js';
import type { HostStateStore } from '../hostState.js';
import type { MemorySync } from '../memorySync.js';
import type { RecordImport } from '../recordImport.js';
import type { SecretsStore } from '../secrets.js';
import { CLAUDE_BACKEND_ID } from '../host.js';
import type { Sender } from './router.js';

export interface GreetingServices {
  /** A rejected Claude sign-in, if the host booted without one. */
  oauth: { error?: { message: string } | undefined };
  describeHost: () => WireEvent;
  /** Claude, Codex and ACP account reports, in announcement order. */
  accountReports: () => WireEvent[];
  daemon: Pick<Daemon, 'chatState' | 'hostFacts' | 'running' | 'allChatIds'>;
  announceChat: (state: ReturnType<Daemon['chatState']['list']>[number]) => void;
  folderRegistry: Pick<FolderRegistry, 'snapshot'>;
  hostStateStore: Pick<HostStateStore, 'update'>;
  calls: () => CallRecord[];
  warmModelCatalog: (when: string) => void;
  secretsStore: Pick<SecretsStore, 'list'>;
  recordImports: RecordImport[];
  /** Reads the memory folders and asks the server for what changed. */
  memories: Pick<MemorySync, 'connected'>;
  /** Everything waiting on the server for an answer, told the link dropped. */
  failPending: () => void;
}

/** What the host says when the link comes up and undoes when it drops; owns link-up state and which hosts are online. */
export class LinkGreeting {
  online = false;
  /** The other hosts linked right now: a cross-chat call naming one that is down fails inside the turn. */
  readonly onlineHosts = new Set<string>();
  #services: GreetingServices | undefined;
  #snapshotApplied = false;

  constructor(
    private readonly hostId: string,
    private readonly patchHome: string,
    private readonly logger: Logger,
  ) {}

  attach(services: GreetingServices): void {
    if (this.#services !== undefined) throw new Error('LinkGreeting: attach() called twice');
    this.#services = services;
  }

  /** True the first time: the account and key sync has landed, so a missing credential is now a real fault. */
  noteSnapshotApplied(): boolean {
    const first = !this.#snapshotApplied;
    this.#snapshotApplied = true;
    return first;
  }

  recordImportAck(chatId: string): void {
    for (const imp of this.services.recordImports) imp.onAck(chatId);
  }

  private get services(): GreetingServices {
    if (this.#services === undefined) throw new Error('LinkGreeting used before attach()');
    return this.#services;
  }

  readonly onAuthed = (send: Sender, greeting: AuthOkEvent): void => {
    const s = this.services;
    const hostId = this.hostId;
    this.online = true;
    this.onlineHosts.clear();
    for (const host of greeting.hosts) {
      if (host.online && host.hostId !== hostId) this.onlineHosts.add(host.hostId);
    }
    if (s.oauth.error) {
      send({
        type: 'host.unauthenticated',
        hostId,
        backendId: CLAUDE_BACKEND_ID,
        reason: s.oauth.error.message,
      });
    }
    send(s.describeHost());
    for (const report of s.accountReports()) send(report);
    // The server admits chat.state only for chats announced since it started.
    for (const state of s.daemon.chatState.list()) s.announceChat(state);
    send(s.daemon.hostFacts.snapshot());
    for (const ev of s.daemon.running.snapshot()) send(ev);
    // Last: the server reads this folders.list as the end of the re-announcement.
    const folders = s.folderRegistry.snapshot();
    s.hostStateStore.update({ recentFolders: folders.recent.slice(0, 50) });
    send({ type: 'folders.list', hostId, ...folders, chatIds: s.daemon.allChatIds() });
    // Replaces the server's view of calls held here.
    send({ type: 'call.set', hostId, records: s.calls() });
    // A host that has not yet had its first account sync has nothing to read the catalogue with.
    if (this.#snapshotApplied) s.warmModelCatalog('connect');
    send({ type: 'secrets.list', secrets: s.secretsStore.list() });
    for (const imp of s.recordImports) imp.start();
    void s.memories.connected().catch((err: unknown) => {
      this.logger.error({ err }, 'memory sync: could not start');
    });
  };

  readonly onDisconnected = (): void => {
    const s = this.services;
    this.online = false;
    for (const imp of s.recordImports) imp.stop();
    s.failPending();
  };
}
