import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isReservedSpecialThread, withSpokenTimes } from '@patch/wire';
import type { WireEvent } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import { resolveAccountRef } from '../accountsClient.js';
import { OPEN_CHATS_PAGE, filterOpen, pageOpenChats } from '../audio/chatLookup.js';
import { ChatNotFoundError, FolderNotFoundError, NoModelCatalogueError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { createChatDelivery } from '../chatDelivery.js';
import { RemoteRelayError } from '../remote-relay.js';
import {
  INTERRUPT_UNSUPPORTED,
  Refusal,
  RemoteSpawnError,
  parse,
  refuse,
  relayFailure,
} from './errors.js';
import type { RouteKit } from './kit.js';

export interface CrossChatDeps {
  daemon: Daemon;
  emitWire: (event: WireEvent) => void;
  /** Whether this host runs the Manager; when it does not, a local copy of a reserved special thread is stale and send_to / stop relay to the host that does. */
  runsManager: () => boolean;
  /** Is another host linked right now? A call naming an offline host fails within the turn (spec/03 § Cross-chat tools). */
  isHostOnline: (hostId: string) => boolean;
  /**
   * Spawn a chat on ANOTHER host: resolves with that host's own `patch.spawn.response`
   * (spec/03 § Cross-chat tools). Rejects with a `RemoteSpawnError` when the target
   * refused or never answered.
   */
  spawnOnRemoteHost: (req: {
    host: string;
    sourceChatId: string;
    folder: string;
    model?: string;
    prompt?: string;
    preferredAccountId?: string;
  }) => Promise<{ chatId?: string }>;
  /** The accounts this host holds for the backend a model runs on, so `account` on a spawn can be a label. */
  heldAccounts: (model: string | undefined) => Array<{ id: string; label: string }>;
  /** `patch_send_to` to a chat on another host; resolves once the OWNING host has acknowledged the message was queued into its chat. */
  sendToRemoteChat: (req: {
    sourceChatId: string;
    targetChatId: string;
    message: string;
    /** The id the message is delivered under, so its reply can be found by it. */
    localId: string;
    voicePrefix?: string;
    /** A visible caller brings the recipient into view; hidden automation does not. */
    revealTarget: boolean;
  }) => Promise<{ hostName: string } | undefined>;
  /** `patch_stop` to a chat on another host: resolves once the OWNING host has stopped it, rejects with its real error otherwise. */
  stopRemoteChat: (req: { sourceChatId: string; targetChatId: string }) => Promise<void>;
  /** `patch_peek`: the server's answer from its own record and chat status, for a chat on any host. Rejects with a `RemoteRelayError`. */
  peekFromServer: (req: {
    sourceChatId: string;
    targetChatId: string;
    limit?: number;
  }) => Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean }>;
  /** `patch_history`'s sibling to `peekFromServer`. */
  historyFromServer: (req: {
    sourceChatId: string;
    targetChatId: string;
    fromSeq?: number;
    limit?: number;
  }) => Promise<{ events: WireEvent[]; nextFromSeq?: number }>;
  /** The account-wide chat list, each entry naming the host it lives on; only the server sees every host's chats. */
  listAccountChats: (
    sourceChatId: string,
    scope?: 'archived' | 'all' | 'open',
  ) => Promise<Array<{ chatId: string; hostId: string } & Record<string, unknown>>>;
  /** `patch_search_chats`: search every chat on the account, answered by the server from its chat index and record. */
  searchAccountChats: (
    sourceChatId: string,
    query: string,
    limit?: number,
  ) => Promise<{
    results: unknown[];
    truncated: boolean;
    chatsWithoutLog: number;
  }>;
  /** `patch_activity` (spec/06 § Cross-chat toolset): the user's own messages for `[since, until]`, gathered server-side from every host's chat logs. */
  getActivity: (
    sourceChatId: string,
    since: number,
    until: number,
    messagesCursor?: number,
    limit?: number,
    includeSessions?: boolean,
    sessionsCursor?: number,
  ) => Promise<{
    messages: unknown[];
    messagesTruncated: boolean;
    nextMessagesCursor?: number;
    /** Present only when sessions were asked for. */
    chatSessions?: unknown[];
    sessionsTruncated?: boolean;
    nextSessionsCursor?: number;
  }>;
}

const SendToBody = z
  .object({
    chatId: z.string().min(1),
    message: z.string().min(1),
    voicePrefix: z.string().optional(),
    /** Goal to arm on the recipient chat (spec/04 § Goals). Local recipients only. */
    goal: z.string().min(1).optional(),
    /** The sender has been told the target is archived and still wants to wake it. */
    confirmArchived: z.boolean().optional(),
    // Required, not optional: the MCP child always bakes this from its own
    // PATCH_CHAT_ID (packages/host/src/mcp.ts) — it is not an agent-supplied
    // tool argument, so an agent can't omit it, and nothing else in this
    // codebase calls this no-auth UDS endpoint. A request arriving without
    // one is a caller bypassing the MCP wrapper entirely; reject it loudly
    // (NO FALLBACK) instead of defaulting to an untraceable reveal.
    callerChatId: z.string().min(1),
    /**
     * Idempotency key — host dedupes on `(chatId, localId)`. When omitted
     * we synthesise via `crypto.randomUUID()` so retries from the MCP child
     * don't double-deliver. See group 10 BLOCKER B2.
     */
    localId: z.string().min(1).max(128).optional(),
  })
  .strict();

// spec/04 § Send back. The MCP child bakes both ids from PATCH_CHAT_ID /
// PATCH_BRANCH_ID — `patch_send_back` always self-targets the calling branch.
const SendBackBody = z
  .object({
    chatId: z.string().min(1),
    branchId: z.string().min(1),
  })
  .strict();

export const SpawnBody = z
  .object({
    folder: z.string().min(1),
    /**
     * The host to create the chat on (spec/03 § Cross-chat tools). Omitted
     * means THIS host. Naming another host relays the spawn to it through
     * the server.
     */
    host: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    /** Goal to arm on the new chat (spec/04 § Goals). Same-host spawns only. */
    goal: z.string().min(1).optional(),
    callerChatId: z.string().min(1).optional(),
    /** The stored account the chat starts on: its id or its label. Refused if not held. */
    account: z.string().min(1).optional(),
    /** Spawn into Hidden (spec/04 § Hidden) — CLI `--hidden`. Same-machine spawns only. */
    hidden: z.boolean().optional(),
    /** SDK model override (CLI `--model` pass-through; spec/13). */
    model: z.string().min(1).optional(),
    /** SDK permission mode (CLI `--dangerously-skip-permissions`; spec/13). */
    permissionMode: z
      .enum(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])
      .optional(),
  })
  .strict();

const StopParams = z.object({ id: z.string().min(1) }).strict();

const ListChatsQuery = z
  .object({
    scope: z.enum(['archived', 'all', 'open']).optional(),
    /** For scope 'open': where the page starts and how many chats it holds. */
    offset: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    hidden: z.enum(['true', 'false']).optional(),
    jobs: z.enum(['true', 'false']).optional(),
    /** The calling chat, when there is one (the CLI in a terminal has none). */
    callerChatId: z.string().min(1).optional(),
  })
  .strict();

const SearchChatsQuery = z
  .object({
    query: z.string().min(1),
    limit: z.coerce.number().int().positive().max(100).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_activity: since/until are required — the window is always explicit,
// never a silent "whatever the server feels like". The server clamps the
// span and page size (cross-host.ts); this schema only validates shape.
const ActivityQuery = z
  .object({
    since: z.coerce.number().int().nonnegative(),
    until: z.coerce.number().int().nonnegative(),
    messagesCursor: z.coerce.number().int().nonnegative().optional(),
    /** Also return chat dwell sessions; a `sessionsCursor` implies it. */
    includeSessions: z
      .enum(['true', 'false', '1', '0'])
      .transform((v) => v === 'true' || v === '1')
      .optional(),
    sessionsCursor: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    /** The calling chat — correlates the account-wide activity RPC to the server. */
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_history: the 200 hard cap is a CLAMP, not a rejection (mirrors the
// job-runs route). A caller asking for limit:5000 must get the first 200
// events, not a 400.
const HistoryQuery = z
  .object({
    fromSeq: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    /** The calling chat, named on the request the server answers. */
    callerChatId: z.string().min(1).optional(),
  })
  .strict();

export function registerCrossChat(app: FastifyInstance, kit: RouteKit, deps: CrossChatDeps): void {
  const { daemon, emitWire } = deps;
  const { logged, limit } = kit;
  // What a cross-chat tool answers an agent: each moment also told in the account's zone.
  const spoken = <T>(payload: T): T => withSpokenTimes(payload, Date.now(), accountTimeZone());
  const isForeignSpecialThread = (chatId: string): boolean =>
    !deps.runsManager() && isReservedSpecialThread(chatId);
  // patch_send_to's delivery: the one shared with the Manager call's send_to_chat.
  const deliverToChat = createChatDelivery({
    daemon,
    runsManager: deps.runsManager,
    sendToRemoteChat: deps.sendToRemoteChat,
    emitWire,
  });
  // patch_send_to with no caller-supplied localId gets a fresh random one per
  // call, so a retried tool call (client timeout, transport replay) was
  // delivered to the recipient again and again. Remember what each caller just
  // sent each target and answer an identical repeat inside the window without
  // delivering it a second time.
  const SEND_TO_DEDUPE_MS = 30_000;
  const recentSendTos = new Map<string, number>();
  // A send whose outcome the caller never learned (the relay timed out, or the link
  // dropped while it waited): the server may well have taken it. The retry reuses its
  // localId, so whoever already holds the message dedupes it instead of delivering a
  // second copy; a refusal is definite and leaves nothing here.
  const unsettledSendTos = new Map<string, { localId: string; at: number }>();
  // patch_peek — spec/06: returns { chat_state, events, truncated }, built by
  // the server from its record and chat status (spec/03 § Cross-chat tools):
  //   chat_state — the chat's list entry and server status, with its host and
  //                whether that host is online.
  //   events     — the most-recent slice of the chat's record
  //                (default limit 50, configurable via ?limit up to 200).
  //   truncated  — true when older entries exist beyond the returned slice; the
  //                calling agent should call patch_history to paginate.
  // No LLM summary pass, and no host is asked: a chat on an offline host
  // reads like any other.
  app.get<{ Params: { id: string }; Querystring: { limit?: string; callerChatId?: string } }>(
    '/internal/peek/:id',
    async (req) => {
      let limit = 50;
      if (req.query.limit !== undefined) {
        const parsed = Math.floor(Number(req.query.limit));
        // Floored first: 0.5 is "positive" but would ask for zero events.
        if (!Number.isFinite(parsed) || parsed < 1) {
          throw refuse(400, 'invalid_input', 'limit must be a positive number');
        }
        limit = Math.min(200, parsed);
      }
      const { callerChatId } = req.query;
      return logged({ tool: 'patch_peek', callerChatId, targetChatId: req.params.id }, async () => {
        try {
          return spoken(
            await deps.peekFromServer({
              sourceChatId: callerChatId ?? 'cli',
              targetChatId: req.params.id,
              limit,
            }),
          );
        } catch (err) {
          throw relayFailure(err);
        }
      });
    },
  );

  // patch_send_to.
  app.post('/internal/send-to', async (req) => {
    const body = parse(SendToBody, req.body);
    const { chatId, message, voicePrefix, callerChatId, goal } = body;
    return logged({ tool: 'patch_send_to', callerChatId, targetChatId: chatId }, async () => {
      // Archiving is the user saying "finished", and a message wakes the chat, so
      // the sender is stopped before anything is sent, goal set or dedupe claimed
      // and must ask the user (spec/04 § Lifecycle). Local targets only: the
      // archive state of a chat on another host is not known here.
      if (daemon.chatState.get(chatId)?.status === 'archived' && !body.confirmArchived) {
        throw refuse(
          409,
          'target_archived',
          `patch_send_to: chat ${chatId} was archived, which the user does this on purpose, and a message would start it running again. Nothing was sent. Ask the user whether to wake it; if they say yes, resend with confirmArchived: true.`,
        );
      }
      // A hidden automation often delegates work and receives the result through
      // patch_send_to. Treating that host-to-host return as though a visible
      // agent had deliberately surfaced the recipient leaked every hidden job into
      // the main sidebar. Only a caller the user can already see reveals its target.
      // callerChatId is always present (required above); an unknown/stale id
      // still reveals, same safe default as before.
      const revealTarget = daemon.chatState.get(callerChatId)?.hidden !== true;
      const dedupeKey = JSON.stringify([
        callerChatId,
        chatId,
        voicePrefix ?? '',
        message,
        goal ?? '',
      ]);
      // Prune on every call, including ones that carry a localId, so the map
      // cannot grow unbounded when callers always pass one.
      const now = Date.now();
      for (const [k, at] of recentSendTos) {
        if (now - at >= SEND_TO_DEDUPE_MS) recentSendTos.delete(k);
      }
      for (const [k, u] of unsettledSendTos) {
        if (now - u.at >= SEND_TO_DEDUPE_MS) unsettledSendTos.delete(k);
      }
      const localId = body.localId ?? unsettledSendTos.get(dedupeKey)?.localId ?? randomUUID();
      if (body.localId === undefined && recentSendTos.has(dedupeKey)) {
        return { ok: true, queued: true, duplicate: true };
      }
      limit(`send_to:${callerChatId}`);
      // Claimed BEFORE the awaits: the retry this guard exists for arrives while
      // the first call is still in flight. Released on any failure so a genuine
      // retry after an error still goes through.
      const dedupeClaimed = body.localId === undefined;
      if (dedupeClaimed) recentSendTos.set(dedupeKey, Date.now());
      try {
        // A goal is set on a chat here only; elsewhere it is refused below.
        if (goal !== undefined) {
          if (isForeignSpecialThread(chatId)) throw new ChatNotFoundError(chatId);
          await daemon.goals.setGoal(chatId, goal);
        }
        // Read before the send: delivering un-archives the target, and the sender
        // is told it was archived (spec/04 § Lifecycle).
        const targetWasArchived = daemon.chatState.get(chatId)?.status === 'archived';
        // A busy chat never refuses a message: it waits in the chat's turn queue,
        // behind the running turn, exactly as one typed into it would. `queued`
        // says which happened: true behind a running turn, false when it ran now.
        const targetActivity = daemon.stateEvent.activity(chatId);
        const queued =
          targetActivity !== null && targetActivity !== 'idle' && targetActivity !== 'errored';
        // Accepted, not finished: the sender is inside its own turn and must not
        // wait out the target's.
        const delivery = await deliverToChat({
          callerChatId,
          chatId,
          message,
          localId,
          revealTarget,
          ...(voicePrefix !== undefined ? { voicePrefix } : {}),
        });
        if (targetWasArchived) {
          return {
            ok: true,
            queued,
            targetWasArchived: true,
            note: 'The target chat was archived. The message un-archived it and it is running again.',
          };
        }
        return delivery.held
          ? {
              ok: true,
              queued: true,
              note: `The computer that chat ${chatId} lives on is offline. The message is held and the chat will get it, in order, when the computer is back.`,
            }
          : { ok: true, queued };
      } catch (err) {
        if (dedupeClaimed) recentSendTos.delete(dedupeKey);
        const definite =
          err instanceof ChatNotFoundError ||
          (err instanceof RemoteRelayError && err.code !== 'sdk_error');
        if (dedupeClaimed && !definite) {
          unsettledSendTos.set(dedupeKey, { localId, at: Date.now() });
        } else {
          unsettledSendTos.delete(dedupeKey);
        }
        const code =
          err instanceof RemoteRelayError
            ? err.code
            : err instanceof ChatNotFoundError
              ? goal !== undefined
                ? 'goal_remote_unsupported'
                : 'chat_not_found'
              : 'sdk_error';
        if (code === 'goal_remote_unsupported') {
          throw refuse(
            400,
            code,
            `patch_send_to: chat ${chatId} is not on this host, and a goal can only be set on a chat here. Nothing was sent.`,
          );
        }
        throw refuse(
          code === 'chat_not_found' ? 404 : err instanceof RemoteRelayError ? 502 : 500,
          code,
          err,
        );
      }
    });
  });

  // patch_send_back (spec/04 § Send back).
  app.post('/internal/send-back', async (req) => {
    const { chatId, branchId } = parse(SendBackBody, req.body);
    return logged(
      { tool: 'patch_send_back', callerChatId: chatId, targetChatId: chatId },
      async () => {
        try {
          const result = await daemon.branches.sendBackToParent(chatId, branchId);
          if (!result.ok) throw refuse(409, 'refused', result.error);
          return { ok: true };
        } catch (err) {
          if (err instanceof Refusal) throw err;
          throw err instanceof ChatNotFoundError
            ? refuse(404, 'chat_not_found', err)
            : refuse(500, 'sdk_error', err);
        }
      },
    );
  });

  // patch_spawn.
  app.post('/internal/spawn', async (req) => {
    const input = parse(SpawnBody, req.body);
    const {
      folder,
      host,
      name,
      prompt,
      callerChatId,
      model,
      permissionMode,
      account,
      goal,
      hidden,
    } = input;
    if (callerChatId !== undefined && daemon.delegates.isDelegate(callerChatId)) {
      throw refuse(
        403,
        'forbidden',
        'An agent cannot start agents or chats; only a chat the user is in can.',
      );
    }
    return logged({ tool: 'patch_spawn', callerChatId }, async (entry) => {
      limit(`spawn:${callerChatId ?? 'anonymous'}`);
      let preferredAccountId: string | undefined;
      if (account !== undefined) {
        try {
          preferredAccountId = resolveAccountRef(account, deps.heldAccounts(model));
        } catch (err) {
          throw refuse(400, 'account_not_found', err);
        }
      }
      // spec/03 § Cross-chat tools — a call whose target is on the calling chat's
      // own host is short-circuited in-process; one naming another host
      // goes over the wire, relayed by the server to that host.
      if (host !== undefined && host !== daemon.hostId) {
        if (hidden === true) {
          throw refuse(
            400,
            'hidden_remote_unsupported',
            `patch_spawn: hidden can only be set on a chat created on this machine, not on ${host}. No chat was created.`,
          );
        }
        if (goal !== undefined) {
          throw refuse(
            400,
            'goal_remote_unsupported',
            `patch_spawn: a goal can only be set on a chat created on this host, not on ${host}. No chat was created.`,
          );
        }
        if (!callerChatId) {
          throw refuse(400, 'invalid_input', 'a cross-host spawn needs a calling chat');
        }
        if (!deps.isHostOnline(host)) {
          // Resolved INSIDE the turn rather than buffered: a tool result is part
          // of a turn in progress, and the agent decides what to do about the
          // host being down.
          throw refuse(409, 'host_offline', `patch_spawn: host ${host} is not online`);
        }
        // The named host answers with its OWN outcome (spec/03 § Cross-chat
        // tools). NO FALLBACK: this used to return `created:'remote'` the instant
        // the frame left, so a host that refused the spawn — no model
        // catalogue, unknown folder — reported success to an agent that then
        // orchestrated a chat which did not exist.
        try {
          const remote = await deps.spawnOnRemoteHost({
            host,
            sourceChatId: callerChatId,
            folder,
            ...(model !== undefined ? { model } : {}),
            ...(prompt !== undefined ? { prompt } : {}),
            ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
          });
          entry.targetChatId = remote.chatId;
          return {
            host,
            folder,
            created: 'remote' as const,
            ...(remote.chatId !== undefined ? { chatId: remote.chatId } : {}),
          };
        } catch (err) {
          const code = err instanceof RemoteSpawnError ? err.code : 'sdk_error';
          throw refuse(
            code === 'folder_not_found' ? 404 : code === 'no_model_catalogue' ? 409 : 502,
            code,
            err,
          );
        }
      }
      let chatId: string;
      try {
        chatId = await daemon.spawner.spawn({
          folder,
          ...(name !== undefined ? { name } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(hidden === true ? { hidden: true } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
          ...(callerChatId !== undefined ? { spawnedByChatId: callerChatId } : {}),
        });
      } catch (err) {
        // A host with no model catalogue is its own answer to the agent
        // (spec/04 § Spawn): it names a model or connects the credential there.
        // Folding it into `sdk_error` would tell the agent to retry the same
        // model-less spawn forever.
        const code =
          err instanceof FolderNotFoundError
            ? 'folder_not_found'
            : err instanceof NoModelCatalogueError
              ? 'no_model_catalogue'
              : 'sdk_error';
        throw refuse(
          code === 'folder_not_found' ? 404 : code === 'no_model_catalogue' ? 409 : 500,
          code,
          err,
        );
      }
      entry.targetChatId = chatId;
      if (goal !== undefined) {
        try {
          await daemon.goals.setGoal(chatId, goal);
        } catch (err) {
          throw refuse(
            500,
            'goal_failed',
            `patch_spawn created chat ${chatId} but setting its goal failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      if (callerChatId) {
        emitWire({
          type: 'patch.spawn',
          sourceChatId: callerChatId,
          // A local `patch_spawn` creates the chat on THIS host. The frame is
          // the audit record of that, so it names the host explicitly
          // rather than leaving a reader to assume the caller's.
          hostId: daemon.hostId,
          folder,
          ...(model !== undefined ? { model } : {}),
          prompt: prompt ?? '',
        });
      }
      // Names the host, so the agent can address the new chat afterwards
      // without assuming it landed on its own.
      return { chatId, host: daemon.hostId };
    });
  });

  // patch_history — a page of the chat's record, read from the server
  // (spec/03 § Cross-chat tools) whichever host owns the chat.
  app.get<{ Params: { id: string } }>('/internal/history/:id', async (req) => {
    const { id } = parse(StopParams, req.params);
    const q = parse(HistoryQuery, req.query);
    return logged(
      { tool: 'patch_history', callerChatId: q.callerChatId, targetChatId: id },
      async () => {
        try {
          return spoken(
            await deps.historyFromServer({
              sourceChatId: q.callerChatId ?? 'cli',
              targetChatId: id,
              ...(q.fromSeq !== undefined ? { fromSeq: q.fromSeq } : {}),
              ...(q.limit !== undefined ? { limit: Math.min(200, q.limit) } : {}),
            }),
          );
        } catch (err) {
          throw relayFailure(err);
        }
      },
    );
  });

  // patch_list_chats.
  app.get('/internal/chats', async (req) => {
    const q = parse(ListChatsQuery, req.query);
    // spec/03 § Cross-chat tools, spec/12 § Chat status — the list spans the
    // account and every entry carries the server's status, so only the server
    // can answer. NO FALLBACK to this host's own chats: a list that silently
    // omits another host's chats, or shows this host's view of a status, reads
    // as the truth when it is not. A caller outside a chat (the CLI in a
    // terminal) names none.
    return logged({ tool: 'patch_list_chats', callerChatId: q.callerChatId }, async () => {
      let chats: Awaited<ReturnType<typeof deps.listAccountChats>>;
      try {
        chats = await deps.listAccountChats(q.callerChatId ?? 'cli', q.scope);
      } catch (err) {
        throw refuse(502, 'server_unreachable', err);
      }
      if (q.scope === 'open') {
        const wanted = (v: 'true' | 'false' | undefined): boolean | undefined =>
          v === undefined ? undefined : v === 'true';
        const narrowed = filterOpen(chats, { hidden: wanted(q.hidden), jobs: wanted(q.jobs) });
        return spoken(pageOpenChats(narrowed, q.offset ?? 0, q.limit ?? OPEN_CHATS_PAGE));
      }
      return spoken({ chats });
    });
  });

  // patch_search_chats — answered by the server for the whole account; no
  // local fallback, a partial answer would read as "nothing else matches".
  app.get('/internal/search-chats', async (req) => {
    const q = parse(SearchChatsQuery, req.query);
    return logged({ tool: 'patch_search_chats', callerChatId: q.callerChatId }, async () => {
      let answer: Awaited<ReturnType<typeof deps.searchAccountChats>>;
      try {
        answer = await deps.searchAccountChats(q.callerChatId, q.query, q.limit);
      } catch (err) {
        throw refuse(502, 'search_unavailable', err);
      }
      // The agent finds a chat by its chatId and reads it with patch_peek /
      // patch_history, which route to the owning machine themselves. Naming the
      // machine here only invites the agent to reason about hosts.
      return spoken({
        ...answer,
        results: (answer.results as Array<Record<string, unknown>>).map(
          ({ hostId: _hostId, ...rest }) => rest,
        ),
      });
    });
  });

  // patch_activity — gathered server-side from every host's chat logs
  // (spec/06 § Cross-chat toolset): no local fallback exists, unlike
  // patch_list_chats's own-host partial view.
  app.get('/internal/activity', async (req) => {
    const q = parse(ActivityQuery, req.query);
    return logged({ tool: 'patch_activity', callerChatId: q.callerChatId }, async () => {
      try {
        return spoken(
          await deps.getActivity(
            q.callerChatId,
            q.since,
            q.until,
            q.messagesCursor,
            q.limit,
            q.includeSessions,
            q.sessionsCursor,
          ),
        );
      } catch (err) {
        throw refuse(502, 'activity_unavailable', err);
      }
    });
  });

  // patch_stop.
  app.post<{ Params: { id: string } }>('/internal/stop/:id', async (req) => {
    const { id } = parse(StopParams, req.params);
    const callerChatId =
      typeof (req.body as { callerChatId?: unknown } | undefined)?.callerChatId === 'string'
        ? ((req.body as { callerChatId?: string }).callerChatId as string)
        : undefined;
    return logged({ tool: 'patch_stop', callerChatId, targetChatId: id }, async () => {
      limit(`stop:${callerChatId ?? 'anonymous'}`);
      try {
        // stopChat is already idempotent (no-op if already idle).
        // We still prefer to surface chat-not-found so callers learn typos.
        if (!daemon.chatState.has(id)) {
          // Not on this host: relay to whichever host owns it. NO
          // FALLBACK — the owner's refusal (or silence) comes back as the error.
          if (!callerChatId) throw new ChatNotFoundError(id);
          await deps.stopRemoteChat({ sourceChatId: callerChatId, targetChatId: id });
          return { ok: true };
        }
        if (daemon.refusals.refuseUnlessCapable(id, 'interrupt')) {
          throw new Refusal(409, INTERRUPT_UNSUPPORTED);
        }
        await daemon.stopChat(id, 'other');
        if (callerChatId) {
          emitWire({ type: 'patch.stop', sourceChatId: callerChatId, targetChatId: id });
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof Refusal) throw err;
        const notFound =
          err instanceof ChatNotFoundError ||
          (err instanceof RemoteRelayError && err.code === 'chat_not_found');
        throw refuse(notFound ? 404 : 500, notFound ? 'chat_not_found' : 'sdk_error', err);
      }
    });
  });
}
