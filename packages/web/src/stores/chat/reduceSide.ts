import type { PendingPermission } from '../types.js';
import { bump, ensureRow } from './draft.js';
import { rowsStateOf } from '@patch/wire/rows';
import type { Draft, Handlers } from './draft.js';

/** `openCallIds` is the client's own guess at which calls are in flight; see `chat.state` and `chat.message` for where it clears. */
function setOpenCalls(d: Draft, chatId: string, next: (open: string[]) => string[]): void {
  const row = d.chats[chatId]!;
  d.chats[chatId] = { ...row, openCallIds: next(row.openCallIds ?? []) };
}

export const sideHandlers: Handlers = {
  'chat.branches'(d, e) {
    ensureRow(d, e.chatId);
    d.branchGraphs = {
      ...d.branchGraphs,
      [e.chatId]: { activeBranchId: e.activeBranchId, branches: e.branches },
    };
  },

  'chat.tool_run_summary'(d, e) {
    bump(d, e.chatId, e.seq);
    const first = e.callIds[0];
    if (first === undefined) return;
    d.toolRunSummaries = {
      ...d.toolRunSummaries,
      [e.chatId]: {
        ...d.toolRunSummaries[e.chatId],
        [first]: {
          callIds: e.callIds,
          summary: e.summary,
          ...(e.error !== undefined ? { error: e.error } : {}),
          ...(e.live === true ? { live: true } : {}),
        },
      },
    };
  },

  'chat.voice_handoff'(d, e) {
    bump(d, e.chatId, e.seq);
  },

  'chat.running'(d, e) {
    d.running = {
      ...d.running,
      [e.chatId]: { items: e.items, ...(e.problems ? { problems: e.problems } : {}) },
    };
  },

  'chat.artifact'(d, e) {
    bump(d, e.chatId, e.seq);
  },

  'chat.tool_call'(d, e) {
    bump(d, e.chatId, e.seq);
    setOpenCalls(d, e.chatId, (o) => (o.includes(e.callId) ? o : [...o, e.callId]));
  },

  'chat.tool_result'(d, e) {
    bump(d, e.chatId, e.seq);
    setOpenCalls(d, e.chatId, (o) => o.filter((id) => id !== e.callId));
  },

  'chat.note'(d, e) {
    bump(d, e.chatId, e.seq);
  },

  'chat.provider_context'(d, e) {
    // One row per `providerType`: the latest text, a repeat count, and the first seq as its position.
    const row = ensureRow(d, e.chatId);
    const held = row.providerContext?.[e.providerType];
    // A history read re-delivers events already applied; counting them again would double-count.
    if (held && e.seq <= held.lastSeq) {
      bump(d, e.chatId, e.seq);
      return;
    }
    bump(d, e.chatId, e.seq, {
      providerContext: {
        ...row.providerContext,
        [e.providerType]: {
          label: e.label,
          text: e.text,
          count: (held?.count ?? 0) + 1,
          firstSeq: held?.firstSeq ?? e.seq,
          lastSeq: e.seq,
        },
      },
    });
  },

  'chat.permission_request'(d, e) {
    const perm: PendingPermission = {
      requestId: e.requestId,
      tool: e.request.tool,
      description: e.request.description,
      args: e.request.args,
      ...(e.expiry !== undefined ? { expiry: e.expiry } : {}),
    };
    // A side branch's own question goes to the side panel, not the main transcript.
    if (e.branchId !== undefined && e.branchId !== d.branchGraphs[e.chatId]?.activeBranchId) {
      const key = `${e.chatId}::${e.branchId}`;
      const held = d.sideThreadPermissions[key] ?? [];
      if (!held.some((p) => p.requestId === e.requestId)) {
        d.sideThreadPermissions = { ...d.sideThreadPermissions, [key]: [...held, perm] };
      }
      return;
    }
    // The server re-emits pending requests on every replay; `requestId` is the identity.
    const row = ensureRow(d, e.chatId);
    const held = d.timelines[e.chatId];
    if (
      row.pendingPermissions.some((p) => p.requestId === e.requestId) ||
      (held && rowsStateOf(held).held.byKey.has(`p${e.requestId}`))
    ) {
      bump(d, e.chatId, e.seq);
      return;
    }
    d.chats[e.chatId] = { ...row, pendingPermissions: [...row.pendingPermissions, perm] };
  },
};
