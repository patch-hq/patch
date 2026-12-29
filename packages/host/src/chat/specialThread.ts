import { statSync } from 'node:fs';
import { basename } from 'node:path';
import {
  isReservedSpecialThread,
  providerDescriptor,
  providerForModel,
  HOST_CALLER_ID,
  SPECIAL_THREAD_IDS,
  type ChatMovedEvent,
  type ManagerFinishedChat,
  type ManagerFinishedResultEvent,
} from '@patch/wire';
import { noteFor } from '../notes.js';
import { prompts } from '../promptStore.js';
import { readTrack } from '../readTrack.js';
import type { ChatPart } from './context.js';
import type { RemoteHost } from '../link/remoteHost.js';
import { count, spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';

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
  return count(n, 'message');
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

/** What a finished chat last said, and when it and the user last spoke, as its record has them. */
export interface FinishedReply {
  text: string;
  /** When the reply was sent; null when the record has no time for it. */
  at: number | null;
  /** When the user last sent the chat a message; null when the server does not say. */
  userAt: number | null;
}

/** The note that tells the Manager a chat finished: where it is, when it and the user last spoke, and its last reply. */
export function managerFinishedNote(
  chat: { name: string; folder: string; chatId: string; hostName?: string | null; hostId: string },
  reply: string | FinishedReply,
  now: number = Date.now(),
): string {
  const r = typeof reply === 'string' ? { text: reply, at: null, userAt: null } : reply;
  const when = (at: number | null): string =>
    at === null ? '(not in its record)' : spokenTime(at, now, accountTimeZone());
  return noteFor(
    'note.manager-finished',
    {
      chat: chat.chatId,
      host: chat.hostName ?? chat.hostId,
      folder: chat.folder,
      replied: when(r.at),
      wrote: when(r.userAt),
      reply: r.text,
    },
    chatLabel(chat).replace(/[\]\n]/g, ' '),
  );
}

/** The note a fresh session of a special thread starts with: the recent conversation, quoted. */
export function handoffNote(name: string, carried: number, lines: readonly string[]): string {
  return noteFor('note.handoff', {
    thread: name,
    count: String(carried),
    conversation: lines.join('\n\n'),
  });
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

export type SpecialThreadHost = ChatPart<
  'chatLog' | 'voice' | 'intake' | 'startup',
  'hostId' | 'hostName'
>;

/**
 * What makes the special threads (the Manager above all) different from an
 * ordinary chat: a prompt and a folder the server sets, a bounded context that
 * rotates the provider session, and finished chats delivered into it. Also
 * owns session retirement, which a chat whose session is lost shares.
 */
export class SpecialThread {
  /** A Manager folder waiting for the Manager to be idle. */
  private wantedFolder: string | undefined;

  constructor(
    private readonly host: SpecialThreadHost,
    /** The Manager's context window in messages; unset until the server says. */
    private window?: number,
  ) {}

  setContextWindow(window: number): void {
    this.window = window;
  }

  /** The Manager prompt, for the chat's turn: only the Manager gets it. */
  promptFor(chatId: string): string | undefined {
    return chatId === SPECIAL_THREAD_IDS.manager ? prompts.text('agent.manager-prompt') : undefined;
  }

  /** A provider that takes no system prompt is never given the Manager prompt; said once per session. */
  noteNotApplied(chatId: string, model: string | undefined): void {
    if (prompts.text('agent.manager-prompt').trim() === '') return;
    const meta = this.host.metaStore.read(chatId);
    if (!meta || meta.managerPromptNoted === true) return;
    this.host.metaStore.update(chatId, (m) => ({ ...m, managerPromptNoted: true }));
    const provider = providerDescriptor(providerForModel(model)).label;
    const text = `Manager prompt not applied · ${provider} takes no system prompt`;
    this.host.events.notice(chatId, text, { type: 'notice', text });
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
    this.host.startup.hydratedFromDisk.delete(chatId);
    if (opts.why !== undefined) {
      this.host.events.notice(
        chatId,
        `The model's memory of this chat ends here: ${opts.why}. The next message starts a new session.`,
        { type: 'session_gone' },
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
    const state = chatState.require(chatId);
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
      this.host.events.notice(chatId, 'Cleared · new session', {
        type: 'notice',
        text: 'Cleared · new session',
      });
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
    await this.host.intake.sendInput({
      chatId,
      message: `${handoff.note}Picking up after a scheduled session rotation.`,
      localId: `rotation-${chatId}-${this.host.now()}`,
      origin: 'machine',
    });
  }

  /** The chat's numbering moves forward to `nextSeq`, never back, and is saved at once. */
  continueFrom(chatId: string, nextSeq: number): void {
    const state = this.host.chatState.require(chatId);
    if (nextSeq <= state.nextSeq) return;
    state.nextSeq = nextSeq;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      nextSeq: Math.max(m.nextSeq, nextSeq),
      updatedAt: this.host.now(),
    }));
  }

  /**
   * The chat carries on the branches the server holds, on the branch it was on. Sessions are per host, so
   * every branch starts without one: the next turn begins a fresh session.
   */
  continueOnTrack(chatId: string, track: NonNullable<ChatMovedEvent['track']>): void {
    if (!track.branches.some((b) => b.branchId === track.activeBranchId)) {
      throw new Error(
        `chat.moved: ${chatId} is on ${track.activeBranchId}, which is not one of its branches`,
      );
    }
    this.retireSession(chatId);
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      branches: track.branches.map(({ running: _running, ...b }) => b),
      activeBranchId: track.activeBranchId,
    }));
  }

  /** The chat's switched-off tools as the server holds them, over any this host kept from before. */
  takeDisabledTools(chatId: string, off: string[]): void {
    const disabledTools = off.length > 0 ? off : undefined;
    this.host.chatState.require(chatId).disabledTools = disabledTools;
    this.host.metaStore.update(chatId, (m) => ({ ...m, disabledTools }));
  }

  /** Tell the Manager which chats finished: one machine turn with a `Finished · <name>` note per chat. */
  async deliverFinished(
    req: {
      runId: string;
      chats: ManagerFinishedChat[];
      windowMinutes?: number;
    },
    peek: RemoteHost['peekFromServer'],
  ): Promise<ManagerFinishedResultEvent> {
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
        let reply: FinishedReply;
        try {
          const last = await this.lastAssistantText(chat, peek);
          reply = { ...last, text: last.text || '(no reply in its record)' };
        } catch (err) {
          host.logger.warn(
            { chatId: chat.chatId, err: (err as Error).message },
            'manager-finished: could not read the chat’s last reply',
          );
          reply = {
            text: `(its last reply could not be read: ${(err as Error).message})`,
            at: null,
            userAt: null,
          };
        }
        return managerFinishedNote(chat, reply, host.now());
      }),
    );
    try {
      await host.intake.sendInput({
        chatId: manager,
        message: notes.join('') + finishedLine(req.chats, req.windowMinutes),
        localId: `finished-${req.runId}`,
        origin: 'machine',
      });
    } catch (err) {
      const message = (err as Error).message;
      host.logger.error({ runId: req.runId, err: message }, 'manager-finished: not delivered');
      // The server sends these chats again; the thread says why they are late.
      const text = `Finished chats not delivered: ${message}`;
      host.events.notice(manager, text, { type: 'notice', text });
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
    const text = `${label} · the last ${carriedWords(handoff.carried)} carried over`;
    this.host.events.notice(chatId, text, { type: 'notice', text });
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
      const text = `Folder not changed: ${wanted} is not a folder on ${this.host.opts.hostName?.() ?? this.host.opts.hostId}`;
      events.notice(chatId, text, { type: 'notice', text });
      return;
    }
    state.folder = wanted;
    metaStore.update(chatId, (m) => ({ ...m, folder: wanted, folderRefused: undefined }));
    const hadSession = state.sessionId !== undefined;
    this.retireSession(chatId);
    const changed = `Folder changed · ${wanted}${hadSession ? ' · new session' : ''}`;
    events.notice(chatId, changed, { type: 'notice', text: changed });
    logger.info({ folder: wanted }, 'manager: folder changed');
    this.host.emitState(chatId);
  }

  /** The chat's user and assistant messages on its active track, from Patch's record. */
  private recordMessages(chatId: string): RecordedMessage[] {
    const meta = this.host.metaStore.read(chatId);
    if (!meta) return [];
    const branchId = meta.activeBranchId;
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
    const inVoiceNote = this.host.voice.noteSeqs(chatId);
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
      note: handoffNote(name, recent.length, lines),
    };
  }

  /** A finished chat's last assistant message, from the server's record via the `patch_peek` relay. */
  private async lastAssistantText(
    chat: ManagerFinishedChat,
    peekFromServer: RemoteHost['peekFromServer'],
  ): Promise<FinishedReply> {
    // Patch reads it, for the wake the person switched on: no agent asks.
    const peek = await peekFromServer(
      { sourceChatId: HOST_CALLER_ID, targetChatId: chat.chatId, limit: 1 },
      {},
    );
    const state = peek.chat_state as {
      lastMessages?: unknown;
      lastMessage?: unknown;
      lastUserActivity?: unknown;
    } | null;
    if (!state || !Array.isArray(state.lastMessages)) {
      throw new Error('the Patch server did not say what the chat last said; update the server');
    }
    const replies = (state.lastMessages as { role?: unknown; ts?: unknown }[]).filter(
      (m) => m.role === 'assistant',
    );
    const ts = replies[replies.length - 1]?.ts;
    return {
      text: typeof state.lastMessage === 'string' ? state.lastMessage : '',
      at: typeof ts === 'number' ? ts : null,
      userAt: typeof state.lastUserActivity === 'number' ? state.lastUserActivity : null,
    };
  }
}
