import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { CHAT_ID_PARAM, definedOnly, type ToolCtx } from './ctx.js';

export function registerCrossChat(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_peek',
    {
      _meta: {
        blurb:
          "Reads another chat's status and latest entries from the server, without messaging it (read-only).",
      },
      description:
        "Read another chat's status and the latest entries of its record, from the Patch server. Returns { chat_state, events, truncated, pending }: pending is what the chat is waiting on a person for (an open question or permission request); chat_state has chatId, name, folder, chatStatus (the server's status: state such as idle, running, waiting_for_user, host_offline, failed, with any reason), status (lifecycle), pinned, model, lastUpdated, lastMessages (its latest 20 user and assistant messages: role, content, seq, ts), lastMessage (the latest assistant message), lastError and eventCount (how many entries the chat has ever had); events is the latest slice of the record (default 50, up to 200 via limit); truncated:true means older entries exist — call patch_history to paginate. Use to check what a sibling chat is doing without sending a message. Read-only, no summary pass. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
      inputSchema: {
        chatId: z.string().min(1).describe(CHAT_ID_PARAM),
        limit: z.number().int().positive().max(200).optional(),
      },
    },
    async ({ chatId, limit }) => {
      // callerChatId correlates a cross-host relay to this chat and rate-limits it: the target may not be local.
      return run(contract.peek, {
        params: { id: chatId },
        query: definedOnly({ limit: limit?.toString(), callerChatId: caller.chatId }),
      });
    },
  );

  server.registerTool(
    'patch_send_to',
    {
      _meta: {
        blurb:
          'Delivers a message into another existing chat, labelled as from this chat (agent-to-agent).',
      },
      description:
        "Agent-to-agent. Deliver a message as a user-turn into another existing chat — the recipient's agent is told it is an automatic message from this chat. It is never refused for the chat being busy: mid-turn it queues behind the current turn and is delivered in order (the result says `queued: true`; `queued: false` means it started at once). Pass an idempotent localId if you want retries to dedupe. If the target chat is archived the call is refused and nothing is sent: archiving is deliberate and a message would restart the chat, so ask the user first and only then resend with confirmArchived: true.",
      inputSchema: {
        chatId: z.string().min(1).describe(CHAT_ID_PARAM),
        message: z.string().min(1),
        voicePrefix: z
          .string()
          .optional()
          .describe(
            'Tag prepended to the delivered turn to mark it as spoken input. Leave unset for ordinary text.',
          ),
        localId: z.string().min(1).max(128).optional(),
        confirmArchived: z
          .boolean()
          .optional()
          .describe('Set only after the user has agreed to wake an archived target chat.'),
        goal: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Arm a goal on the RECIPIENT chat (replaces any it has), judged by Patch's evaluator when it stops.",
          ),
      },
    },
    async ({ chatId, message, voicePrefix, localId, goal, confirmArchived }) => {
      return run(contract.sendTo, {
        body: definedOnly({
          chatId,
          message,
          callerChatId: caller.chatId,
          confirmArchived,
          goal,
          voicePrefix,
          localId,
        }),
      });
    },
  );

  server.registerTool(
    'patch_send_back',
    {
      _meta: {
        blurb:
          "Posts a side branch's conclusion back into its parent track as a quiet, summarised row.",
      },
      description:
        'Only callable from a SIDE BRANCH — a chat you were started as a side thread of another conversation, not a chat started directly. Posts your conclusion back into the parent track as a quiet row carrying a short summary the host generates from what you were asked and what you last said. Refused if you are not running on a side branch, or if this branch already sent back once.',
      inputSchema: {},
    },
    async () => {
      const { chatId, branchId } = caller;
      if (!branchId) {
        throw new Error(
          'patch_send_back: this turn is not running on a side branch (NO FALLBACK — there is no parent to send back to)',
        );
      }
      return run(contract.sendBack, { body: { chatId, branchId } });
    },
  );
}
