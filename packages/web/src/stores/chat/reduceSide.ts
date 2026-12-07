import type { PendingPermission } from '../types.js';
import { appendOnce, bump, ensureRow, insertLive, ownTimeline } from './draft.js';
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
    // A replayed older state never overwrites a newer one.
    if ((d.voiceHandoffs[e.chatId]?.[e.rowSeq]?.seq ?? -1) > e.seq) return;
    const { type: _t, chatId: _c, branchId: _b, ...view } = e;
    d.voiceHandoffs = {
      ...d.voiceHandoffs,
      [e.chatId]: { ...d.voiceHandoffs[e.chatId], [e.rowSeq]: view },
    };
  },

  'chat.delegate_update'(d, e) {
    bump(d, e.chatId, e.seq);
    const held = d.delegateUpdates[e.chatId]?.[e.delegateId];
    d.delegateUpdates = {
      ...d.delegateUpdates,
      [e.chatId]: {
        ...d.delegateUpdates[e.chatId],
        [e.delegateId]: {
          label: e.label,
          status: e.status,
          ...(e.outOfCredit ? { outOfCredit: e.outOfCredit } : {}),
          since: e.runStartedAt ?? held?.since ?? d.now,
          ...(e.lastActivityAt !== undefined ? { lastActivityAt: e.lastActivityAt } : {}),
          ...(e.followUp ? { followUp: true } : {}),
          ...(e.paused ? { paused: true } : {}),
          ...(e.model !== undefined ? { model: e.model } : {}),
        },
      },
    };
  },

  'chat.artifact'(d, e) {
    bump(d, e.chatId, e.seq);
    const entry = {
      seq: e.seq,
      kind: 'artifact' as const,
      artifactId: e.artifactId,
      artifactTitle: e.title,
      artifactUrl: e.url,
      artifactPath: e.path,
      at: d.now,
    };
    // A republish (same artifactId) replaces its card in place.
    const at = d.timelines[e.chatId]?.findIndex((x) => x.artifactId === e.artifactId) ?? -1;
    if (at < 0) {
      insertLive(ownTimeline(d, e.chatId), entry);
      return;
    }
    ownTimeline(d, e.chatId)[at] = entry;
    d.republished.push(e.url);
  },

  'chat.tool_call'(d, e) {
    const entry = {
      seq: e.seq,
      kind: 'tool_call' as const,
      tool: e.tool,
      toolArgs: e.args,
      callId: e.callId,
      at: d.now,
      ...(e.startedAt !== undefined ? { startedAt: e.startedAt } : {}),
    };
    // A call's identity is its callId: a re-delivery at another seq is not a second row.
    if (appendOnce(d, e.chatId, entry, 'callId')) {
      setOpenCalls(d, e.chatId, (o) => (o.includes(e.callId) ? o : [...o, e.callId]));
    }
  },

  'chat.tool_result'(d, e) {
    const entry = {
      seq: e.seq,
      kind: 'tool_result' as const,
      tool: e.tool,
      toolResult: e.result,
      ...(e.isError === true ? { toolIsError: true } : {}),
      callId: e.callId,
      at: d.now,
    };
    if (appendOnce(d, e.chatId, entry, 'seq', 'callId')) {
      setOpenCalls(d, e.chatId, (o) => o.filter((id) => id !== e.callId));
    }
  },

  'chat.note'(d, e) {
    appendOnce(d, e.chatId, {
      seq: e.seq,
      kind: 'note',
      noteLabel: e.label,
      content: e.text,
      at: e.createdAt ?? d.now,
    });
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
    if (row.pendingPermissions.some((p) => p.requestId === e.requestId)) {
      bump(d, e.chatId, e.seq);
      return;
    }
    const added = appendOnce(
      d,
      e.chatId,
      {
        seq: e.seq,
        kind: 'permission',
        tool: e.request.tool,
        requestId: e.requestId,
        permissionDescription: e.request.description,
        toolArgs: e.request.args,
        ...(e.expiry !== undefined ? { permissionExpiry: e.expiry } : {}),
        at: d.now,
      },
      'requestId',
    );
    if (added) {
      d.chats[e.chatId] = {
        ...d.chats[e.chatId]!,
        pendingPermissions: [...row.pendingPermissions, perm],
      };
    }
  },
};
