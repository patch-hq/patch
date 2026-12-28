// What a host's frames do to a chat's row.

import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { personFieldsOf, rowOnState, spawnedRow } from './chat-row.js';
import { withStatus, type StatusLookups, type TurnDetails } from './chat-facts.js';
import type { ChatStatusFacts } from './chat-status.js';
import type { ChatSummary } from '@patch/wire';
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
  /** The job a spawn sent for this chat was for; asked once, as the chat lands. */
  takeSpawnJob: (chatId: string) => string | null;
}

export class ChatFrames {
  private readonly applied = new WeakMap<object, Promise<ChatSummary | undefined>>();
  /** The row each `chat.state` frame made, with a person's outstanding changes kept over the host's values. */
  private readonly made = new WeakMap<object, ChatSummary>();

  constructor(private readonly t: FrameTarget) {}

  /** Resolves to the row the frame made, once stored; the same promise to whoever asks again, so a late caller can wait on it. */
  observe(event: WireEvent): Promise<ChatSummary | undefined> {
    const done = this.applied.get(event);
    if (done) return done;
    const written = this.apply(event);
    this.applied.set(event, written);
    return written;
  }

  private async apply(event: WireEvent): Promise<ChatSummary | undefined> {
    switch (event.type) {
      case 'folders.list':
        this.t.hosts().synced(event.hostId);
        return undefined;
      case 'host.chat_facts':
        await this.t.hosts().snapshot(event.hostId, event.chats, event.complete === true);
        return undefined;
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
        // A spawn the server is holding is not dropped by the host's word: the chat keeps what was written into it
        // and says why it could not start (`chat-routes/spawn.ts`).
        if (
          SPAWN_TIME_ERROR_CODES.has(event.error.code) &&
          this.t.held(event.chatId)?.spawnHeld !== true
        ) {
          await this.t.remove(event.chatId);
        }
        return undefined;
      default:
        return undefined;
    }
  }

  /** A frame another stage passed on in a changed form: the write made for `from` is the one `to` waits on. */
  markApplied(from: WireEvent, to: WireEvent): void {
    const done = this.applied.get(from);
    if (done) this.applied.set(to, done);
  }

  gate(event: WireEvent): WireEvent {
    const written = this.observe(event);
    let out = event;
    const row = event.type === 'chat.state' ? this.t.held(event.chatId) : undefined;
    const made = this.made.get(event);
    if (event.type === 'chat.state' && row && made) {
      // None of these is the server's word as the host put it, so the server's own replace them.
      const {
        chatStatus: _status,
        feedPos: _pos,
        archivedAt: _archived,
        deletedAt: _deleted,
        ...facts
      } = event;
      void [_status, _pos, _archived, _deleted];
      out = {
        ...facts,
        ...personFieldsOf(made),
        ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
        ...(row.feedPos !== undefined ? { feedPos: row.feedPos } : {}),
      };
    }
    this.applied.set(out, written);
    return out;
  }

  private async spawned(event: Extract<WireEvent, { type: 'chat.spawned' }>): Promise<ChatSummary> {
    const jobId = this.t.takeSpawnJob(event.chatId);
    const held = this.t.held(event.chatId);
    if (held) {
      if (held.spawnHeld === undefined) return held;
      const { spawnHeld: _held, ...taken } = held;
      return this.t.put(taken);
    }
    const row = spawnedRow(event, jobId, this.t.now());
    // A spawn owed its first turn is born running, not idle.
    return this.t.put(
      withStatus(row, this.t.factsOf(event.chatId), this.t.look(), this.t.now(), {
        own: true,
        logger: this.t.logger,
      }),
    );
  }

  private async changeHeld(
    chatId: string,
    change: (row: ChatSummary) => ChatSummary,
  ): Promise<ChatSummary | undefined> {
    const row = this.t.held(chatId);
    return row && this.t.put(change(row));
  }

  private async stateOf(
    event: Extract<WireEvent, { type: 'chat.state' }>,
  ): Promise<ChatSummary | undefined> {
    const was = this.t.held(event.chatId);
    if (!was) {
      this.t.logger.warn(
        { chatId: event.chatId, type: 'chat.state' },
        'chat-state: ignoring chat.state for a chat with no row',
      );
      return undefined;
    }
    const held = this.t.look().heldFields(was.hostId, event.chatId, event.inboxApplied);
    const row = rowOnState(was, event, this.t.now(), held);
    this.made.set(event, row);
    const next = withStatus(row, this.t.factsOf(event.chatId), this.t.look(), this.t.now(), {
      own: false,
      logger: this.t.logger,
    });
    const turn: TurnDetails = {
      ...(event.turnOrigin !== undefined ? { turnOrigin: event.turnOrigin } : {}),
      ...(event.stoppedBy !== undefined ? { stoppedBy: event.stoppedBy } : {}),
      ...(event.turnSummary !== undefined ? { turnSummary: event.turnSummary } : {}),
    };
    return this.t.put(next, turn);
  }
}
