import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerGoals(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_goal_set',
    {
      _meta: {
        blurb:
          "Sets this chat's goals in order; Patch's judge marks the current one when the chat stops.",
      },
      description:
        "Set THIS chat's goals — the same mechanism the goal editor and `/goal <condition>` set from " +
        'the composer. One set per chat; calling this again REPLACES whatever goals were set before. ' +
        'Each goal is text, and a goal with `items` is a checklist whose items are the definition of done; ' +
        'goals run in order, each starting when the one before is met. When the chat has stopped, ' +
        "Patch's own judge marks the current goal's items against the conversation: work left continues " +
        'with its reason as guidance, and when every item is done the next goal starts. Unlike the composer ' +
        'command, calling this tool does NOT also send the text as a turn — it only arms the judge, since ' +
        'you are already mid-conversation. Visible to the user the whole time, in a row above the chat.',
      inputSchema: {
        goals: z
          .array(
            z.object({
              text: z.string().min(1),
              items: z.array(z.string().min(1)).max(200).optional(),
            }),
          )
          .min(1)
          .max(50),
      },
    },
    async (args) =>
      run(contract.goalSet, { body: definedOnly({ chatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_goal_get',
    {
      _meta: {
        blurb: "Reads this chat's active goal + live progress, or its most recently finished one.",
      },
      description:
        "Read THIS chat's goals: each goal's checklist with the judge's marks and notes (open, done, " +
        'needs_you), which goal is current, and the phase (working, waiting, check_failed, complete). `null` if no goal is set on this chat (none was ever set, or it was cleared).',
      inputSchema: {},
    },
    async () => run(contract.goalGet, { query: { chatId: caller.chatId } }),
  );
}
