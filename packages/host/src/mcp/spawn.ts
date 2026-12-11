import { z } from 'zod';
import * as contract from '../control/contract/index.js';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerSpawn(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_spawn',
    {
      description:
        "Create a brand-new persistent chat in a folder, optionally on ANOTHER host. Returns the new chatId and the host it was created on; a spawn the target host refuses (unknown folder, no model catalogue there) fails with that host's own reason, so a result you get back is a chat that really exists. Use when the user wants a new long-lived, user-visible chat as an artifact — not for work that should finish inside this turn. `host` is the hostId of the host to create it on (see patch_list_chats for which hosts chats live on); omitted means this host. `model` is optional — the target host picks its own last-used model. `account` is optional — the id or label of the stored Claude/ChatGPT account the chat starts on (see patch_list_accounts); omitted, the chat runs on whichever account is first in the shared order. An account the host does not hold is refused, never ignored.",
      inputSchema: {
        folder: z.string().min(1),
        host: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        prompt: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        account: z.string().min(1).optional(),
        goal: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Arm a goal on the NEW chat, judged by Patch's evaluator after each of its turns.",
          ),
      },
    },
    async ({ folder, host, name, prompt, model, account, goal }) => {
      // A cross-host spawn blocks until the NAMED host answers. NO FALLBACK: a refusal or an
      // unanswered call is a tool error naming the host, never a result for a chat that was
      // never created.
      try {
        return await run(contract.spawn, {
          body: definedOnly({
            folder,
            callerChatId: caller.chatId,
            goal,
            host,
            account,
            model,
            name,
            prompt,
          }),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          host !== undefined
            ? `patch_spawn on host ${host} failed, no chat was created: ${message}`
            : `patch_spawn failed, no chat was created: ${message}`,
        );
      }
    },
  );

  server.registerTool(
    'patch_list_accounts',
    {
      description:
        "List the shared Claude and ChatGPT accounts every host draws from, in the order a chat with no account of its own tries them, with each backend's routing strategy. Each account has an `id` and a `label` — either is accepted as `account` on patch_spawn. Reordering is a CLI job (`patch accounts order`).",
      inputSchema: {},
    },
    async () => run(contract.accounts, {}),
  );
}
