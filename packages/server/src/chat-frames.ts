// What a host's frames do to a chat's row.

import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { rowOnState, spawnedRow } from './chat-row.js';
import { withStatus, type StatusLookups, type TurnDetails } from './chat-facts.js';
import type { ChatStatusFacts } from './chat-status.js';
import type { ChatSummary } from './chat-summary.js';
import type { HostGroup } from './host-group.js';

/** A host's own word that a chat never came to exist. */
const SPAWN_TIME_ERROR_CODES: ReadonlySet<string> = new Set(['folder_not_found']);

export interface FrameTarget {
  hosts(): HostGroup;
  held(chatId: string): ChatSummary | undefined;
  put(next: ChatSummary, turn?: TurnDetails): Promise<ChatSummary>;
  remove(chatId: string): Promise<void>;
  factsOf(chatId: string): ChatStatusFacts;
  look(): StatusLookups;
  now(): number;
  logger: Pick<Logger, 'warn' | 'error'>;
  jobChatLinks: { get(chatId: string): string | null } | undefined;
}

export class ChatFrames {
  private readonly applied = new WeakSet<object>();

  constructor(private readonly t: FrameTarget) {}

  observe(event: WireEvent): Promise<void> {
    if (this.applied.has(event)) return Promise.resolve();
    this.applied.add(event);
    switch (event.type) {
      case 'folders.list':
        this.t.hosts().synced(event.hostId);
        return Promise.resolve();
      case 'host.chat_facts':
        return this.t.hosts().snapshot(event.hostId, event.chats, event.complete === true);
      case 'chat.spawned':
        return this.spawned(event);
      case 'chat.branches':
        return this.changeHeld(event.chatId, (row) => ({
          ...row,
          branches: event.branches,
          activeBranchId: event.activeBranchId,
        }));
      case 'chat.state':
        return this.stateOf(event);
      case 'chat.error':
        return SPAWN_TIME_ERROR_CODES.has(event.error.code)
          ? this.t.remove(event.chatId)
          : Promise.resolve();
      default:
        return Promise.resolve();
    }
  }

  /** A frame another stage passed on in a changed form: already applied, so `observe` leaves it. */
  markApplied(event: WireEvent): void {
    this.applied.add(event);
  }

  gate(event: WireEvent): WireEvent {
    void this.observe(event);
    let out = event;
    const row = event.type === 'chat.state' ? this.t.held(event.chatId) : undefined;
    if (event.type === 'chat.state' && row) {
      // Whatever a host put in these is not the server's word, so it goes.
      const { chatStatus: _status, feedPos: _pos, ...facts } = event;
      void _status;
      void _pos;
      out = {
        ...facts,
        ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
        ...(row.feedPos !== undefined ? { feedPos: row.feedPos } : {}),
      };
    }
    this.applied.add(out);
    return out;
  }

  private async spawned(event: Extract<WireEvent, { type: 'chat.spawned' }>): Promise<void> {
    if (this.t.held(event.chatId)) return;
    const links = this.t.jobChatLinks;
    await this.t.put(spawnedRow(event, links?.get(event.chatId) ?? null, this.t.now()));
  }

  private async changeHeld(
    chatId: string,
    change: (row: ChatSummary) => ChatSummary,
  ): Promise<void> {
    const row = this.t.held(chatId);
    if (row) await this.t.put(change(row));
  }

  private async stateOf(event: Extract<WireEvent, { type: 'chat.state' }>): Promise<void> {
    const was = this.t.held(event.chatId);
    if (!was) {
      this.t.logger.warn(
        { chatId: event.chatId, type: 'chat.state' },
        'chat-state: ignoring chat.state for a chat with no row',
      );
      return;
    }
    const row = rowOnState(was, event, this.t.now());
    const next = withStatus(row, this.t.factsOf(event.chatId), this.t.look(), this.t.now(), {
      own: false,
      logger: this.t.logger,
    });
    const turn: TurnDetails = {
      ...(event.turnOrigin !== undefined ? { turnOrigin: event.turnOrigin } : {}),
      ...(event.stoppedBy !== undefined ? { stoppedBy: event.stoppedBy } : {}),
      ...(event.turnSummary !== undefined ? { turnSummary: event.turnSummary } : {}),
    };
    await this.t.put(next, turn);
  }
}
