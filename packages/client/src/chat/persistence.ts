import type { Span, WireEvent } from '@patch/wire';
import { permissionEndOf, type PermissionEnd } from '@patch/wire/rows';
import { platform } from '../platform.js';
import type { ChatRow } from './row.js';

/** One thing that settled a request, in the order they came. */
export interface PermissionStep {
  decision: 'approve' | 'deny';
  answers?: Record<string, string>;
  ended?: PermissionEnd;
}

/** The steps with this one added, or null when the last already says it. */
export function addStep(
  steps: readonly PermissionStep[],
  {
    decision,
    answers,
    ended,
  }: { [K in keyof PermissionStep]: PermissionStep[K] | undefined } & {
    decision: PermissionStep['decision'];
  },
): PermissionStep[] | null {
  const last = steps[steps.length - 1];
  if (
    last?.decision === decision &&
    last.ended === ended &&
    JSON.stringify(last.answers) === JSON.stringify(answers)
  ) {
    return null;
  }
  return [
    ...steps,
    {
      decision,
      ...(answers !== undefined ? { answers } : {}),
      ...(ended !== undefined ? { ended } : {}),
    },
  ];
}

/** What a surface kept of one chat: its durable events, the span they cover, the answers given to cached questions, and the track they belong to. */
export interface PersistedTranscript {
  events: unknown[];
  span: Span;
  branchId: string | null;
  resolutions: {
    requestId: string;
    steps: PermissionStep[];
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
    ended?: PermissionEnd,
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
  /** An artifact was republished: for a surface that holds copies of pages. An open page hears it from the server. */
  artifactRepublished?(url: string): void;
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

function groupByChat(events: readonly unknown[]): Map<string, unknown[]> {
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
    persistence.saveResolution(
      event.chatId,
      event.requestId,
      decisionOf(event),
      event.answers,
      permissionEndOf(event),
    );
  }
}
