// The requests a chat has open, in one map, and what can be asked of it. `ChatPermissions` adds how they are raised and answered.

import type { ChatPermissionRequestEvent } from '@patch/wire';
import { chatDirOf } from '../meta.js';
import type { ChatPart } from '../chat/context.js';
import { computeEditInfo, resolveAbsForChat } from '../chat/permissionEdits.js';
import { ASK_USER_QUESTION } from '../chat/permissionPolicy.js';
import { writeOpenRequests, type OpenRequest } from './kept.js';

export type PermissionsHost = ChatPart<
  | 'turnControl'
  | 'permissionMode'
  | 'turnOrigins'
  | 'lifecycle'
  | 'snooze'
  | 'sessionTurns'
  | 'liveChats'
  | 'folderTrust',
  'hostId'
>;

export interface Request extends OpenRequest {
  /** Absolute path of the file an edit request would change, for the file browser's dirty marker. */
  editPath?: string;
}

export const asArgs = (args: unknown): Record<string, unknown> =>
  args && typeof args === 'object' ? (args as Record<string, unknown>) : {};

export class Requests {
  /** Every request kept, by id. One with an `answer` is settled and only waits to be run or collected. */
  protected readonly requests = new Map<string, Request>();
  /** Asked of this host's person and of nobody's call: not kept for a restart, which asks again when it matters. */
  protected readonly transient = new Set<string>();

  constructor(protected readonly host: PermissionsHost) {}

  protected unanswered(): Request[] {
    return [...this.requests.values()].filter((r) => r.answer === undefined);
  }

  private openOn(chatId: string): Request[] {
    return this.unanswered().filter((r) => r.ev.chatId === chatId);
  }

  /** The requests outstanding on `chatId`, oldest first. */
  requestsFor(chatId: string): ChatPermissionRequestEvent[] {
    return this.openOn(chatId).map((r) => r.ev);
  }

  /** Every request outstanding on this host, for a server that holds approvals only while it runs. */
  snapshot(): ChatPermissionRequestEvent[] {
    return this.unanswered().map((r) => r.ev);
  }

  hasPending(chatId: string): boolean {
    return this.openOn(chatId).length > 0;
  }

  /** When each request outstanding on `chatId` was asked. */
  pendingSince(chatId: string): number[] {
    return this.openOn(chatId).map((r) => r.since);
  }

  /** The most recent request outstanding on `chatId`. */
  pendingFor(chatId: string): string | undefined {
    return this.openOn(chatId).at(-1)?.ev.requestId;
  }

  /**
   * Whether a card waits, in any chat, that input to this computer's screen could answer in the person's
   * place: a sensitive action's, or any at all when outside content is behind the input. Names the first.
   */
  heldFromScreen(restricted: boolean): { chatId: string; requestId: string } | undefined {
    const held = this.unanswered().find(
      ({ ev }) => restricted || ev.request.sensitive !== undefined,
    );
    return held && { chatId: held.ev.chatId, requestId: held.ev.requestId };
  }

  /**
   * The approvals outstanding on `chatId` that a spoken yes or no may answer, oldest first: not a question,
   * which neither answers, nor a sensitive action, which only the person in an app does.
   */
  approvalsFor(chatId: string): ChatPermissionRequestEvent[] {
    return this.requestsFor(chatId).filter(
      ({ request }) => request.tool !== ASK_USER_QUESTION && request.sensitive === undefined,
    );
  }

  /** Files the agent has proposed to edit and the user has not yet approved. */
  dirtyFilePaths(chatId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.openOn(chatId)) if (r.editPath) out.add(r.editPath);
    return out;
  }

  protected persist(chatId: string): void {
    const kept = [...this.requests.values()]
      // A Patch request with nothing to run it by lives only as long as the call that waits on it.
      .filter(
        (r) =>
          !this.transient.has(r.ev.requestId) &&
          r.ev.chatId === chatId &&
          (r.run !== undefined || r.ev.request.sensitive === undefined),
      )
      .map(({ editPath: _path, ...open }): OpenRequest => open);
    if (kept.length > 0) this.host.liveChats.add(chatId);
    writeOpenRequests(chatDirOf(this.host.metaStore, chatId), kept);
  }

  protected editOf({ chatId, request }: ChatPermissionRequestEvent): Pick<Request, 'editPath'> {
    const edit = computeEditInfo(request.tool, asArgs(request.args));
    if (!edit) return {};
    const folder = this.host.chatState.get(chatId)?.folder ?? '';
    return { editPath: resolveAbsForChat(folder, edit.filePath) };
  }
}
