import * as contract from '@patch/wire/control';
import { type ToolCtx } from './ctx.js';

/** The one tool only a goal's judge chat is offered; it reads the working chat with the tools every chat has. */
export function registerJudge(ctx: ToolCtx): void {
  const { server, run } = ctx;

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
    async () => run(contract.judgeStatus, {}),
  );
}
