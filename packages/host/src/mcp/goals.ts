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
          "Sets this chat's goals in order, each prose or a checklist; Patch's judge marks the current one when the chat stops.",
      },
      description:
        "Set THIS chat's goals — the same mechanism the goal editor and `/goal <condition>` set from " +
        'the composer. One set per chat; calling this again REPLACES whatever goals were set before. ' +
        'Each goal is text, and a goal with `items` is a checklist whose items are the definition of done; ' +
        'goals run in order, each starting when the one before is met. When the chat has stopped, ' +
        "Patch's own judge marks the current goal's items against the conversation: work left continues " +
        'with its reason as guidance, and when every item is done the next goal starts. Unlike the composer ' +
        'command, calling this tool does NOT also send the text as a turn — it only arms the judge, since ' +
        'you are already mid-conversation. Visible to the user the whole time, in a row above the chat. ' +
        '`strictness` is how far the judge goes (default: the account setting); `remindEvery` restates the ' +
        'goal to you every N turns or minutes; `checkInEvery` has the judge also say whether the work is on ' +
        'track every N turns or minutes (off track is told to the agent, so it corrects course without the user).',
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
        strictness: z.enum(['trust', 'review', 'full']).optional(),
        remindEvery: z
          .object({ unit: z.enum(['turns', 'minutes']), n: z.number().int().min(1).max(10000) })
          .optional(),
        checkInEvery: z
          .object({ unit: z.enum(['turns', 'minutes']), n: z.number().int().min(1).max(10000) })
          .optional(),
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
        'needs_you), which goal is current, and the phase (working, needs_you, waiting, paused, met, ' +
        'impossible). `null` if no goal is set on this chat (none was ever set, or it was cleared).',
      inputSchema: {},
    },
    async () => run(contract.goalGet, { query: { chatId: caller.chatId } }),
  );

  server.registerTool(
    'patch_goal_appeal',
    {
      _meta: {
        blurb:
          "Disputes the goal judge's mark on one checklist item, with an argument and evidence the judge checks itself.",
      },
      description:
        "Dispute the goal judge's mark on one item of THIS chat's current goal. Name the item (its id is in " +
        'patch_goal_get), say which mark you think is right (done, needs_you or open), argue why, and give ' +
        'evidence the judge can check itself: a step of a skill you are following (for example one that ' +
        'says to stop and confirm with the user), a message from the user, a file, or a tool result. The ' +
        'judge reads the evidence itself and answers your appeal specifically, accepting or rejecting with ' +
        'a reason; you get that reply back. If it accepts, the item takes that mark. If it rejects, carry ' +
        'on, or appeal again with better evidence. Use it when you think the mark is wrong, not to avoid ' +
        'work you can do yourself.',
      inputSchema: {
        itemId: z.string().min(1).describe('The id of the item whose mark you dispute.'),
        mark: z.enum(['open', 'done', 'needs_you']).describe('The mark you say is right.'),
        argument: z.string().min(1).describe('Why that mark is right and the ruling is not.'),
        evidence: z
          .array(
            z.object({
              kind: z
                .enum(['skill_step', 'user_message', 'file', 'tool_result'])
                .describe('What sort of evidence this is.'),
              where: z
                .string()
                .min(1)
                .describe(
                  'Where the judge finds it: the skill and step, the message, the file path, the tool call.',
                ),
              quote: z.string().min(1).optional().describe('The exact words, when it is text.'),
            }),
          )
          .min(1),
      },
    },
    async (args) => run(contract.goalAppeal, { body: { chatId: caller.chatId, ...args } }),
  );
}
