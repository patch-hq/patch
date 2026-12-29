import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerSpawn(ctx: ToolCtx): void {
  const { server, run } = ctx;

  server.registerTool(
    'patch_spawn',
    {
      _meta: { blurb: 'Creates a brand-new persistent chat in a folder and returns its id.' },
      description:
        'Create a brand-new persistent chat in a folder. Returns the new chatId and the hostId of the computer it was created on; a refused spawn (unknown folder, no model catalogue) fails, so a result you get back is a chat that really exists. Use when the user wants a new long-lived, user-visible chat as an artifact — not for work that should finish inside this turn. Folders belong to a computer: `host` is the hostId of the computer whose folder it is (see hostId in patch_list_chats), omitted means this computer. `model` is optional — omitted, the chat runs on the default model set for agent-started chats (a Patch setting). Name one on purpose: a cheaper model for a simple watcher, a stronger one for real work. `account` is optional — the id or label of the stored Claude/ChatGPT account the chat starts on (see patch_list_accounts); omitted, the chat runs on whichever account is first in the shared order. An account that is not available is refused, never ignored.',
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
          .describe("Arm a goal on the NEW chat, judged by Patch's evaluator when it stops."),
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
            ? `patch_spawn on computer ${host} failed, no chat was created: ${message}`
            : `patch_spawn failed, no chat was created: ${message}`,
        );
      }
    },
  );

  server.registerTool(
    'patch_list_accounts',
    {
      _meta: {
        blurb:
          'Lists the shared Claude and ChatGPT accounts in the order chats try them, with ids, labels, state and remaining usage.',
      },
      description:
        "List the shared Claude and ChatGPT accounts, in the order a chat with no account of its own tries them, with each backend's routing strategy. Each account has an `id` and a `label` — either is accepted as `account` on patch_spawn — and its `state` and, once a host has read it, `usage`: for each window (`session` is the 5-hour pool, `week` the 7-day pool) a `utilization` from 0 to 1 and `resetsAt` in ms-epoch, plus `at` for when it was read. Use it to say how much an account has left. Reordering is a CLI job (`patch accounts order`).",
      inputSchema: {},
    },
    async () => run(contract.accounts, {}),
  );
}
