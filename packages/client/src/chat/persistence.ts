import type { Span, WireEvent } from '@patch/wire';
import { platform } from '../platform.js';
import type { ChatRow } from './row.js';

/** What a surface kept of one chat: its durable events, the span they cover, the answers given to cached questions, and the track they belong to. */
export interface PersistedTranscript {
  events: unknown[];
  span: Span;
  branchId: string | null;
  resolutions: {
    requestId: string;
    steps: { decision: 'approve' | 'deny'; answers?: Record<string, string> }[];
  }[];
}

/** Where a surface keeps what it has already drawn, so a chat opens from the device and the server is asked only for what is newer. */
export interface ChatPersistence {
  /** The chat list as last saved; a surface that reads it synchronously paints before the first frame. */
  loadList(): readonly ChatRow[] | null | Promise<readonly ChatRow[] | null>;
  saveList(rows: () => readonly ChatRow[]): void;
  loadTranscript(chatId: string): Promise<PersistedTranscript | null>;
  saveEvents(chatId: string, events: readonly unknown[], span: Span): void;
  saveResolution(
    chatId: string,
    requestId: string,
    decision: 'approve' | 'deny',
    answers?: Record<string, string>,
  ): void;
  setBranch(chatId: string, branchId: string): void;
  dropTranscript(chatId: string): void;
  pruneTranscripts(keep: ReadonlySet<string>): void;
}

/** What a surface says of itself to the chat store. */
export interface ChatPlatform {
  persistence: ChatPersistence;
  /** Whether the chat is on screen right now. */
  isShown(chatId: string): boolean;
  /** How many chats shown before the current ones keep their transcript in memory; the store's default when unset. */
  recentChats?: number;
  /** An artifact the chat republished is already open on screen: draw it again. */
  artifactRepublished(url: string): void;
}

export function chatPlatform(): ChatPlatform {
  return platform().chats;
}

/** The saved list now when the surface reads it synchronously; otherwise nothing now and `late` with it when it arrives. */
export function savedList(late: (rows: readonly ChatRow[]) => void): readonly ChatRow[] {
  const saved = chatPlatform().persistence.loadList();
  if (!(saved instanceof Promise)) return saved ?? [];
  void saved.then((rows) => rows && late(rows));
  return [];
}

export function groupByChat(events: readonly unknown[]): Map<string, unknown[]> {
  const byChat = new Map<string, unknown[]>();
  for (const event of events) {
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId !== 'string') continue;
    const list = byChat.get(chatId);
    if (list) list.push(event);
    else byChat.set(chatId, [event]);
  }
  return byChat;
}

const decisionOf = (e: Extract<WireEvent, { type: 'chat.permission_response' }>) =>
  e.decision === 'deny' || e.approve === false ? 'deny' : 'approve';

/** Keep what was drawn for each chat, and the answers the host echoed: a response carries no seq, so it cannot be an event of the cache. */
export function keepTranscripts(
  events: readonly WireEvent[],
  spanOf: (chatId: string) => Span | undefined,
): void {
  const { persistence } = chatPlatform();
  for (const [chatId, held] of groupByChat(events)) {
    const span = spanOf(chatId);
    if (span) persistence.saveEvents(chatId, held, span);
  }
  for (const event of events) {
    if (event.type !== 'chat.permission_response' || event.chatId === undefined) continue;
    persistence.saveResolution(event.chatId, event.requestId, decisionOf(event), event.answers);
  }
}
