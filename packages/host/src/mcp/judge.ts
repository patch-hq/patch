import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { type ToolCtx } from './ctx.js';

/** What a goal's judge chat is offered in place of the rest of Patch's tools. */
export function registerJudge(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'judge_search_record',
    {
      _meta: { blurb: 'Searches the chat being judged for text, newest matches first.' },
      description:
        "Search the working chat's record for text. Returns seq, who said it and an excerpt for each match.",
      inputSchema: { query: z.string().min(1) },
    },
    async ({ query }) => run(contract.judgeSearch, { body: { chatId: caller.chatId, query } }),
  );

  server.registerTool(
    'judge_read_record',
    {
      _meta: { blurb: 'Reads a page of the chat being judged from a given entry.' },
      description:
        "Read the working chat's record from a seq: messages, tool calls and their results, oldest first.",
      inputSchema: {
        fromSeq: z.number().int().nonnegative(),
        limit: z.number().int().positive().optional(),
      },
    },
    async ({ fromSeq, limit }) =>
      run(contract.judgeRead, {
        body: { chatId: caller.chatId, fromSeq, ...(limit !== undefined ? { limit } : {}) },
      }),
  );

  server.registerTool(
    'judge_status',
    {
      _meta: {
        blurb: 'What the chat being judged has running or armed, and what waits on the user.',
      },
      description:
        'What the working chat has running or armed (agents, watches, wakes, subscriptions) and what is waiting on the user. A wait the agent describes is valid only if it is listed here.',
      inputSchema: {},
    },
    async () => run(contract.judgeStatus, { query: { chatId: caller.chatId } }),
  );
}
