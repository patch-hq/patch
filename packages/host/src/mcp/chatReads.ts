import { z } from 'zod';
import * as contract from '../control/contract/index.js';
import { CHAT_ID_PARAM, definedOnly, flag, type ToolCtx } from './ctx.js';

export function registerChatReads(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_history',
    {
      description:
        "Paginated read of another chat's record, from the Patch server — for a chat on ANY host, including one whose host is offline. Returns { events, pending, nextFromSeq? }: pending is what the chat is waiting on a person for (an open question or permission request), on every page; events are entries with seq >= fromSeq (default 0), oldest first; pass nextFromSeq as fromSeq for the next page. limit defaults to 50; values above the 200 hard cap are clamped to 200 (not rejected). Use after patch_peek when you need older entries. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
      inputSchema: {
        chatId: z.string().min(1).describe(CHAT_ID_PARAM),
        fromSeq: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe(
            'Event sequence number to start reading from; omit to start at the beginning of the retained history.',
          ),
        limit: z.number().int().positive().optional(),
      },
    },
    async ({ chatId, fromSeq, limit }) => {
      // callerChatId correlates a cross-host relay to this chat.
      return run(contract.history, {
        params: { id: chatId },
        query: definedOnly({ fromSeq, limit, callerChatId: caller.chatId }),
      });
    },
  );

  server.registerTool(
    'patch_list_chats',
    {
      description:
        "List all chats the user has, ACROSS every host on the account, identically whichever host a chat lives on. Each entry has chatId, hostId, name, folder, status (lifecycle), chatStatus (what the chat is doing: idle, running, waiting_for_user, failed, …), pinned, lastUpdated and a one-line preview/statusSummary. Read a chat with patch_peek/patch_history; find one by content with patch_search_chats. An archived chat has status 'archived'; hidden and snoozed chats say so in hidden and snoozed. Default lists current chats only (not archived, hidden or snoozed): pass scope='all' to list every chat that is not deleted (do this before telling the user a chat does not exist), or scope='archived' for archived only. A message to an archived chat brings it back. Sorted: pinned first, then most-recent. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
      inputSchema: { scope: z.enum(['archived', 'all']).optional() },
    },
    async (args) =>
      run(contract.listChats, { query: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_list_open_chats',
    {
      description:
        'List EVERY open chat on the account, across every host: not archived and not deleted; hidden and snoozed chats are included and say so in hidden and snoozed; most hidden chats are job chats, so filter with hidden and jobs (both optional, true or false) to see only the chats a person works in. Active chats first, then snoozed, then hidden, newest activity first within each, paged: returns { total, offset, chats, nextOffset? } and nextOffset is absent on the last page; pass it as offset to continue. Each chat has chatId, hostId, name, folder, status, chatStatus, state (active, snoozed or hidden: say it when you name the chat), hidden, snoozed, lastUpdated and a one-line preview/statusSummary. Use this, not a guess, before telling the user an open chat does not exist; patch_list_chats with an empty-handed default shows current chats only. Every time in the answer also comes as a <name>Spoken field with the clock time and how long ago: quote those, never work a time out from the epoch number.',
      inputSchema: {
        offset: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Where the page starts, default 0.'),
        limit: z
          .number()
          .int()
          .positive()
          .max(200)
          .optional()
          .describe('Chats per page, default 40.'),
        hidden: z
          .boolean()
          .optional()
          .describe(
            'true: only hidden chats; false: only chats that are not hidden; omitted: both.',
          ),
        jobs: z
          .boolean()
          .optional()
          .describe(
            'true: only chats a job started; false: only chats a person started; omitted: both.',
          ),
      },
    },
    async ({ offset, limit, hidden, jobs }) =>
      run(contract.listChats, {
        query: definedOnly({
          callerChatId: caller.chatId,
          scope: 'open' as const,
          hidden: flag(hidden),
          jobs: flag(jobs),
          offset,
          limit,
        }),
      }),
  );

  server.registerTool(
    'patch_search_chats',
    {
      description:
        'Search every chat on the account through the Patch server. Case-insensitive substring match on chat name, folder, status summary and message text. Returns { results, truncated, chatsWithoutLog }: results are best first (name matches outrank body matches, then most recent), each with chatId, name, folder, status, matchedIn and up to three message excerpts (seq, role, text). Every chat that is not deleted is searched, hidden, snoozed and archived included; each result says status, hidden and snoozed. chatsWithoutLog counts chats the server holds no message log for — those were matched on metadata only, so a miss is not proof a chat never said it. Follow up with patch_history for the full chat. Read-only. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host time zone: quote those, never work a time out from the epoch number.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Text to find in chat names, folders, summaries and messages.'),
        limit: z.number().int().positive().max(100).optional().describe('Max chats, default 20.'),
      },
    },
    async (args) =>
      run(contract.searchChats, { query: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_host_log',
    {
      description:
        "Read the end of a host's daemon log, from the Patch server. Name the chat you are debugging with chatId and the log of the host it runs on comes back, with no need to know which host that is; or name a host (its name or id prefix) when no chat is involved, such as finding out why a machine is offline. Give exactly one of the two. Returns { hostId, path, lines } with the last `lines` lines (default 200, up to 2000), oldest first. An offline host cannot be read: the call says so.",
      inputSchema: {
        chatId: z.string().min(1).optional(),
        host: z.string().min(1).optional(),
        lines: z.number().int().positive().max(2000).optional(),
      },
    },
    async (args) =>
      run(contract.hostLog, { query: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_activity',
    {
      description:
        "Read the USER'S OWN messages for a window — not agent output, which is already reachable via patch_peek/patch_history. Returns { messages, messagesTruncated, nextMessagesCursor? }. messages are role='user' turns, oldest first, across every host (chatId, chatName, hostId, folder, text, ts — ms-epoch, kind?). `kind` is absent when a person actually typed the message (composer, voice, a fork/side message); otherwise it names what the host fired on its own behalf instead: 'job' (a job's fire into an existing chat), 'hook' (an agent-response hook's resubmit), 'goal' (a goal evaluator's not-met resubmit), or 'machine' (a self-wake, a finished-chats delivery to the Manager, a patch_delegate relay, a `patch chats send-to` from the CLI, or the todo list advancing). Filter on `kind` being absent to see only what a person wrote. Read from the server's record, so chats on offline hosts are included. `since`/`until` are ms-epoch and the window is capped server-side (30 days) regardless of what you ask for. If `messagesTruncated` is true, re-call with `nextMessagesCursor` as `messagesCursor` (same since/until) to continue. Pass includeSessions:true to ALSO get the user's chat dwell time: `chatSessions` (chatId, chatName, hostId, folder, start, end, durationMs — ms-epoch) are periods a chat was open on a FOCUSED, VISIBLE surface, with `sessionsTruncated` and `nextSessionsCursor?`; page it with `sessionsCursor` (independent of messagesCursor — a list that was not truncated is re-read from `since`). Without includeSessions the result has no session fields. Read-only.",
      inputSchema: {
        since: z.number().int().nonnegative(),
        until: z.number().int().nonnegative(),
        messagesCursor: z.number().int().nonnegative().optional(),
        includeSessions: z.boolean().optional(),
        sessionsCursor: z.number().int().nonnegative().optional(),
        limit: z
          .number()
          .int()
          .positive()
          .max(500)
          .optional()
          .describe('Max rows per list per page, up to 500; page on with messagesCursor.'),
      },
    },
    async ({ since, until, messagesCursor, includeSessions, sessionsCursor, limit }) =>
      run(contract.activity, {
        query: definedOnly({
          callerChatId: caller.chatId,
          since,
          until,
          messagesCursor,
          includeSessions: flag(includeSessions),
          sessionsCursor,
          limit,
        }),
      }),
  );

  server.registerTool(
    'patch_stop',
    {
      description:
        'Stop a running chat (aborts the in-flight SDK query). Idempotent: already-idle chats no-op.',
      inputSchema: { chatId: z.string().min(1).describe(CHAT_ID_PARAM) },
    },
    async ({ chatId }) =>
      run(contract.stop, { params: { id: chatId }, body: { callerChatId: caller.chatId } }),
  );
}
