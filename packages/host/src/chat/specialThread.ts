import { statSync } from 'node:fs';
import { basename } from 'node:path';
import {
  isReservedSpecialThread,
  providerDescriptor,
  providerForModel,
  SPECIAL_THREAD_IDS,
  type AdoptedChat,
  type ManagerFinishedChat,
  type ManagerFinishedResultEvent,
} from '@patch/wire';
import type { ChatLog } from '../chatLog.js';
import type { SendInputOptions } from '../sendOptions.js';
import { noteBlock } from '../notes.js';
import { readTrack } from '../readTrack.js';
import { ChatNotFoundError } from './errors.js';
import type { ChatHostCore } from './hostCore.js';

/** Longest stretch of one message a handover note carries. */
const HANDOVER_MESSAGE_CHARS = 4_000;

/** The window a special thread is bounded to when none is set. */
const DEFAULT_CONTEXT_WINDOW = 80;

/**
 * How many messages a fresh special-thread session is handed (spec/06 §
 * Bounded context): half the window, so the next trim is half a window away
 * and the prompt stays cacheable in between.
 */
export function carriedMessages(window: number): number {
  return Math.max(1, Math.floor(window / 2));
}

/** `1 message`, `2 messages`. */
function carriedWords(n: number): string {
  return `${n} message${n === 1 ? '' : 's'}`;
}

/** A batch interval as the finished-chats line says it. */
function intervalWords(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'day' : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : `${minutes / 60} hours`;
  return `${minutes} min`;
}

/** A finished chat's name, or its folder's last part when it has none. */
function chatLabel(chat: { name: string; folder: string }): string {
  return chat.name.trim() || basename(chat.folder) || chat.folder;
}

/** The plain line after a finished-chats delivery's notes: the chat by name for one, a count otherwise, and the interval for a batch. */
export function finishedLine(
  chats: readonly { name: string; folder: string }[],
  windowMinutes?: number,
): string {
  const within = windowMinutes !== undefined ? ` in the last ${intervalWords(windowMinutes)}` : '';
  if (chats.length === 1) return `${chatLabel(chats[0]!)} finished${within}.`;
  return `${chats.length} chats finished${within}.`;
}

type RecordedMessage = { seq: number; role: 'user' | 'assistant'; content: string };

export interface SpecialThreadHost extends ChatHostCore {
  readonly chatLog: ChatLog;
  readonly hostId: string;
  hostName(): string;
  /** Seqs of the spoken messages the current turn's voice note already carries. */
  voiceNoteSeqs(chatId: string): ReadonlySet<number> | undefined;
  sendInput(req: SendInputOptions): Promise<unknown>;
  /** The chat no longer has a session to resume: its next turn is a first turn. */
  forgetHydration(chatId: string): void;
  peekRemoteChat?(req: {
    sourceChatId: string;
    targetChatId: string;
    limit?: number;
  }): Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean }>;
}

/**
 * What makes the special threads (the Manager above all) different from an
 * ordinary chat: a prompt and a folder the server sets, a bounded context that
 * rotates the provider session, and finished chats delivered into it. Also
 * owns session retirement, which a chat whose session is lost shares.
 */
export class SpecialThread {
  private prompt: string | undefined;
  /** A Manager folder waiting for the Manager to be idle. */
  private wantedFolder: string | undefined;

  constructor(
    private readonly host: SpecialThreadHost,
    /** The Manager's context window in messages; unset until the server says. */
    private window?: number,
  ) {}

  setPrompt(prompt: string): void {
    this.prompt = prompt;
  }

  setContextWindow(window: number): void {
    this.window = window;
  }

  /** The Manager prompt, for the chat's turn: only the Manager gets it. */
  promptFor(chatId: string): string | undefined {
    return chatId === SPECIAL_THREAD_IDS.manager ? this.prompt : undefined;
  }

  /** A provider that takes no system prompt is never given the Manager prompt; said once per session. */
  noteNotApplied(chatId: string, model: string | undefined): void {
    if (this.prompt === undefined || this.prompt.trim() === '') return;
    const meta = this.host.metaStore.read(chatId);
    if (!meta || meta.managerPromptNoted === true) return;
    this.host.metaStore.update(chatId, (m) => ({ ...m, managerPromptNoted: true }));
    const provider = providerDescriptor(providerForModel(model)).label;
    this.host.events.notice(
      chatId,
      `Manager prompt not applied · ${provider} takes no system prompt`,
    );
  }

  /** Point the Manager at a folder: now when idle, else at the start of its next turn. */
  setFolder(folder: string): void {
    this.wantedFolder = folder;
    const state = this.host.chatState.get(SPECIAL_THREAD_IDS.manager);
    if (state && state.activity !== 'running' && state.activity !== 'awaiting-permission') {
      this.applyFolder();
    }
  }

  /**
   * What must happen before a Manager turn starts: a waiting folder change
   * lands, then, past the context window, a fresh session begins and the
   * recent conversation is returned as a visible `Handoff` note for the front
   * of the turn's message. Empty when no handover is due.
   */
  beforeTurn(chatId: string): string {
    this.applyFolder();
    const meta = this.host.metaStore.read(chatId);
    const state = this.host.chatState.get(chatId);
    if (this.window === undefined || this.window <= 0 || !state?.sessionId || !meta) return '';
    if (this.sessionMessages(chatId, meta) < this.window) return '';
    return this.freshSession(chatId, 'New session', this.window).note;
  }

  /** The messages the current session holds: those handed to it in its `Handoff` note and those recorded since it began. */
  sessionMessages(
    chatId: string,
    meta: { sessionFromSeq?: number; sessionCarried?: number },
  ): number {
    const from = meta.sessionFromSeq ?? 0;
    return (
      (meta.sessionCarried ?? 0) + this.recordMessages(chatId).filter((m) => m.seq >= from).length
    );
  }

  /**
   * The chat's provider session is gone or ended. The next turn starts a fresh
   * one; `carried` is how many messages it is handed in a `Handoff` note, and
   * `why` says in the record that the model's memory ends here.
   */
  retireSession(chatId: string, opts: { carried?: number; why?: string } = {}): void {
    const state = this.host.chatState.get(chatId);
    if (state) {
      state.sessionId = undefined;
      state.sessionAccountId = undefined;
    }
    const carried = opts.carried ?? 0;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      sessionId: undefined,
      sessionAccountId: undefined,
      sessionCarried: carried > 0 ? carried : undefined,
      managerPromptNoted: undefined,
      updatedAt: this.host.now(),
    }));
    this.host.forgetHydration(chatId);
    if (opts.why !== undefined) {
      this.host.events.notice(
        chatId,
        `The model's memory of this chat ends here: ${opts.why}. The next message starts a new session.`,
        { sessionGone: true },
      );
    }
  }

  /**
   * Retire a special thread's session and start a fresh one (spec/06 §
   * Session rotation). `carry: false` is Clear: nothing carried and nothing
   * sent. Refuses a chat that is mid-turn.
   */
  async rotate(chatId: string, opts: { carry?: boolean } = {}): Promise<void> {
    const { chatState, logger } = this.host;
    const state = chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (!isReservedSpecialThread(chatId)) {
      throw new Error(`rotateThread: ${chatId} is not a special thread`);
    }
    if (state.activity === 'running' || state.activity === 'awaiting-permission') {
      throw new Error(`rotateThread: ${chatId} is mid-turn`);
    }
    if (state.sessionId === undefined) {
      logger.info({ chatId }, 'rotateThread: no session yet, nothing to rotate');
      return;
    }
    if (opts.carry === false) {
      this.host.events.notice(chatId, 'Cleared · new session');
      this.retireSession(chatId);
      this.host.emitState(chatId);
      return;
    }
    const handoff = this.freshSession(
      chatId,
      'Session rotated',
      this.window ?? DEFAULT_CONTEXT_WINDOW,
    );
    // Patch started the fresh session, not a person.
    await this.host.sendInput({
      chatId,
      message: `${handoff.note}Picking up after a scheduled session rotation.`,
      localId: `rotation-${chatId}-${this.host.now()}`,
      origin: 'machine',
    });
  }

  /** This host takes over a special thread: its record carries on from `nextSeq`, a divider names both hosts, and the approved summary goes as a message. */
  async handOver(
    chatId: string,
    handover: {
      nextSeq: number;
      fromHostName: string;
      toHostName: string;
      message: string;
      folderReset?: string;
    },
  ): Promise<void> {
    this.continueFrom(chatId, handover.nextSeq);
    const at = this.host.now();
    const say = (content: string): void =>
      this.host.events.emit({
        type: 'chat.message',
        chatId,
        role: 'system',
        content,
        seq: this.host.events.nextSeq(chatId),
        createdAt: at,
      });
    say(`Home moved · ${handover.fromHostName} to ${handover.toHostName}`);
    if (handover.folderReset !== undefined) {
      say(`Folder back to the default · ${handover.folderReset} is on ${handover.fromHostName}`);
    }
    if (handover.message.trim() === '') return;
    await this.host.sendInput({
      chatId,
      message: handover.message,
      localId: `handover-${chatId}-${at}`,
      fromUser: true,
    });
  }

  /**
   * This host takes over a chat of a host it replaces (spec/11 § Replacing a
   * host): same id, continuing from the server's high-water mark. A chat this
   * host already has keeps what it has and only moves its numbering forward.
   */
  adopt(chat: AdoptedChat): void {
    const { metaStore, chatState } = this.host;
    if (metaStore.read(chat.chatId) === undefined) {
      const now = this.host.now();
      metaStore.write({
        chatId: chat.chatId,
        folder: chat.folder,
        name: chat.name,
        nextSeq: chat.nextSeq,
        pinned: chat.pinned,
        pinnedAt: chat.pinned ? now : null,
        disabled: false,
        status: chat.status,
        archivedAt: chat.status === 'archived' ? now : null,
        ...(chat.model !== undefined ? { model: chat.model } : {}),
        ...(chat.permissionMode !== undefined ? { permissionMode: chat.permissionMode } : {}),
        ...(chat.sessionId !== undefined ? { sessionId: chat.sessionId } : {}),
        createdAt: chat.createdAt ?? now,
        updatedAt: now,
        lastUserActivity: now,
      });
    }
    if (!chatState.get(chat.chatId)) {
      throw new Error(`adoptChat: ${chat.chatId} could not be loaded after writing its meta.json`);
    }
    this.continueFrom(chat.chatId, chat.nextSeq);
    this.host.emitState(chat.chatId);
  }

  /** The chat's numbering moves forward to `nextSeq`, never back, and is saved at once. */
  continueFrom(chatId: string, nextSeq: number): void {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (nextSeq <= state.nextSeq) return;
    state.nextSeq = nextSeq;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      nextSeq: Math.max(m.nextSeq, nextSeq),
      updatedAt: this.host.now(),
    }));
  }

  /** Tell the Manager which chats finished: one machine turn with a `Finished · <name>` note per chat. */
  async deliverFinished(req: {
    runId: string;
    chats: ManagerFinishedChat[];
    windowMinutes?: number;
  }): Promise<ManagerFinishedResultEvent> {
    const { host } = this;
    const manager = SPECIAL_THREAD_IDS.manager;
    const result = (delivered: number, error?: string): ManagerFinishedResultEvent => ({
      type: 'manager.finished_result',
      runId: req.runId,
      delivered,
      ...(error !== undefined ? { error } : {}),
    });
    const state = host.chatState.get(manager);
    if (!state) return result(0, 'this host does not run the Manager');
    // The server stops collecting for a disabled Manager, but a delivery already on its way still arrives.
    if (state.disabled === true) return result(0, 'the Manager is disabled');
    const notes = await Promise.all(
      req.chats.map(async (chat) => {
        let reply: string;
        try {
          reply = (await this.lastAssistantText(chat)) || '(no reply in its record)';
        } catch (err) {
          host.logger.warn(
            { chatId: chat.chatId, err: (err as Error).message },
            'manager-finished: could not read the chat’s last reply',
          );
          reply = `(its last reply could not be read: ${(err as Error).message})`;
        }
        return noteBlock(
          `Finished · ${chatLabel(chat).replace(/[\]\n]/g, ' ')}`,
          [
            `Chat: ${chat.chatId}`,
            `Host: ${chat.hostName ?? chat.hostId}`,
            `Folder: ${chat.folder}`,
            `Link: patch://chats/${chat.chatId}`,
            '',
            'Last reply:',
            reply,
          ].join('\n'),
        );
      }),
    );
    try {
      await host.sendInput({
        chatId: manager,
        message: notes.join('') + finishedLine(req.chats, req.windowMinutes),
        localId: `finished-${req.runId}`,
        origin: 'machine',
      });
    } catch (err) {
      const message = (err as Error).message;
      host.logger.error({ runId: req.runId, err: message }, 'manager-finished: not delivered');
      // The server sends these chats again; the thread says why they are late.
      host.events.notice(manager, `Finished chats not delivered: ${message}`);
      return { ...result(0, message), recorded: true };
    }
    return result(req.chats.length);
  }

  /** A fresh session handed the last half-window of the record as a visible note, with a divider saying so. */
  private freshSession(
    chatId: string,
    label: string,
    window: number,
  ): { note: string; carried: number } {
    const handoff = this.recordHandoff(chatId, carriedMessages(window));
    this.host.events.notice(
      chatId,
      `${label} · the last ${carriedWords(handoff.carried)} carried over`,
    );
    this.retireSession(chatId, { carried: handoff.carried });
    this.host.logger.info(
      { chatId, label, carried: handoff.carried },
      'special thread: fresh session',
    );
    return handoff;
  }

  /** The Manager folder change, once the Manager is idle: its session is retired with it (a session belongs to its folder). */
  private applyFolder(): void {
    const chatId = SPECIAL_THREAD_IDS.manager;
    const wanted = this.wantedFolder;
    const state = this.host.chatState.get(chatId);
    if (wanted === undefined || !state || state.folder === wanted) return;
    this.wantedFolder = undefined;
    const { metaStore, events, logger } = this.host;
    let isFolder = false;
    try {
      isFolder = statSync(wanted).isDirectory();
    } catch {
      isFolder = false;
    }
    if (!isFolder) {
      logger.error({ folder: wanted }, 'manager: folder refused, not a folder here');
      // Said once per path: the same setting arrives again at every restart.
      if (metaStore.read(chatId)?.folderRefused === wanted) return;
      metaStore.update(chatId, (m) => ({ ...m, folderRefused: wanted }));
      events.notice(
        chatId,
        `Folder not changed: ${wanted} is not a folder on ${this.host.hostName()}`,
      );
      return;
    }
    state.folder = wanted;
    metaStore.update(chatId, (m) => ({ ...m, folder: wanted, folderRefused: undefined }));
    const hadSession = state.sessionId !== undefined;
    this.retireSession(chatId);
    events.notice(chatId, `Folder changed · ${wanted}${hadSession ? ' · new session' : ''}`);
    logger.info({ folder: wanted }, 'manager: folder changed');
    this.host.emitState(chatId);
  }

  /** The chat's user and assistant messages on its active track, from Patch's record. */
  private recordMessages(chatId: string): RecordedMessage[] {
    const meta = this.host.metaStore.read(chatId);
    if (!meta) return [];
    const branchId = meta.activeBranchId ?? this.host.events.branchIdFor(chatId);
    return readTrack(this.host.chatLog, chatId, meta, branchId, -1).flatMap(({ event }) =>
      event.type === 'chat.message' &&
      (event.role === 'user' || event.role === 'assistant') &&
      event.content.trim() !== ''
        ? [{ seq: event.seq, role: event.role, content: event.content }]
        : [],
    );
  }

  /** The last `window` messages of Patch's own record, quoted, for the front of a fresh session's first turn. */
  private recordHandoff(chatId: string, window: number): { note: string; carried: number } {
    const name = chatId === SPECIAL_THREAD_IDS.manager ? 'Manager' : 'Speakers';
    // What this turn's Voice conversation note already gives the agent is not quoted twice.
    const inVoiceNote = this.host.voiceNoteSeqs(chatId);
    const recent = this.recordMessages(chatId)
      .filter((m) => !inVoiceNote?.has(m.seq))
      .slice(-window);
    const lines = recent.map((m) => {
      const text =
        m.content.length > HANDOVER_MESSAGE_CHARS
          ? `${m.content.slice(0, HANDOVER_MESSAGE_CHARS)}…`
          : m.content;
      return `${m.role === 'user' ? 'User' : name}: ${text}`;
    });
    return {
      carried: recent.length,
      note: noteBlock(
        'Handoff',
        `This is a fresh session of the ${name} thread. The last ${recent.length} messages of its conversation follow, as Patch recorded them; older ones are in its history.\n\n${lines.join('\n\n')}`,
      ),
    };
  }

  /** A finished chat's last assistant message, from this host's log or the server's record via the `patch_peek` relay. */
  private async lastAssistantText(chat: ManagerFinishedChat): Promise<string> {
    const { host } = this;
    if (chat.hostId === host.hostId) {
      const meta = host.metaStore.read(chat.chatId);
      if (!meta || !host.chatState.has(chat.chatId)) throw new ChatNotFoundError(chat.chatId);
      const branchId = meta.activeBranchId ?? host.events.branchIdFor(chat.chatId);
      const track = readTrack(host.chatLog, chat.chatId, meta, branchId, -1);
      for (let i = track.length - 1; i >= 0; i--) {
        const event = track[i]!.event;
        if (event.type === 'chat.message' && event.role === 'assistant' && event.content.trim()) {
          return event.content;
        }
      }
      return '';
    }
    if (!host.peekRemoteChat) throw new Error('this host cannot read another host’s chats');
    const peek = await host.peekRemoteChat({
      sourceChatId: SPECIAL_THREAD_IDS.manager,
      targetChatId: chat.chatId,
      limit: 1,
    });
    const state = peek.chat_state as { lastMessages?: unknown; lastMessage?: unknown } | null;
    if (!state || !Array.isArray(state.lastMessages)) {
      throw new Error('the Patch server did not say what the chat last said; update the server');
    }
    return typeof state.lastMessage === 'string' ? state.lastMessage : '';
  }
}
