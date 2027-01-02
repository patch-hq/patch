import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerGoals(ctx: ToolCtx): void {
  const { server, run } = ctx;

  server.registerTool(
    'patch_goal_set',
    {
      _meta: {
        blurb:
          "Sets this chat's goal as ordered steps; Patch's judge reviews each when the chat stops.",
      },
      description:
        "Set THIS chat's goal: an ordered list of steps, the same one the user edits and your own to-do " +
        'list joins. Calling this again REPLACES the steps. Each of `goals` is a step, and its `items` are ' +
        'the lines under it, its definition of done. When the chat has stopped, ' +
        "Patch's own judge reviews the step against the conversation: work left continues " +
        'with its reason as guidance, and when the step is done the next one starts. Unlike the composer ' +
        'command, calling this tool does NOT also send the text as a turn — it only arms the judge, since ' +
        'you are already mid-conversation. Visible to the user the whole time, above the chat.',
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
    async (args) => run(contract.goalSet, { body: definedOnly({ ...args }) }),
  );

  server.registerTool(
    'patch_goal_get',
    {
      _meta: {
        blurb: "Reads this chat's active goal + live progress, or its most recently finished one.",
      },
      description:
        "Read THIS chat's goal: each step with the lines under it and their marks and notes (open, done), " +
        'which step is current, and the phase (working, waiting, complete). `null` if no goal is set on this chat (none was ever set, or it was cleared).',
      inputSchema: {},
    },
    async () => run(contract.goalGet, {}),
  );
}
