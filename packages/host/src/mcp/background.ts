import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerBackground(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_watch',
    {
      _meta: {
        blurb:
          'Runs a shell command as a durable background task this computer owns, holds a real pid for, and can kill.',
      },
      description:
        'Run a command as a DURABLE background task this computer owns — the replacement for ' +
        "Bash's `run_in_background` (disabled: see the tool-call denial for why). Spawns " +
        '`command` as a detached process this computer holds a real pid for, persists it, and returns ' +
        'immediately with `{ taskId }` — it does NOT block this turn. Patch polls it in the ' +
        'background and, once it exits (or, with `wakeOnMatch`, whenever an output line matches), delivers a `[watch]`-prefixed message into THIS chat as a new ' +
        'turn (survives a Patch restart either way — the task keeps running and is re-attached). Use ' +
        'for anything that takes longer than you want to wait: a build, a long test run, a download. ' +
        "Every line the command prints is its progress: the last one shows in the user's task strip, so print short status lines. " +
        'A `timeoutSec` is required, and every hour you are sent a check-in asking whether it is still working as intended. ' +
        "`cwd` defaults to this chat's own folder.",
      inputSchema: {
        command: z.string().min(1),
        description: z
          .string()
          .min(1)
          .describe(
            'Short human label for what this task is, shown in patch_watch_list and the chat.',
          ),
        timeoutSec: z
          .number()
          .int()
          .positive()
          .describe(
            'REQUIRED maximum run time in seconds. Patch kills the task when it is exceeded. Pick a realistic ceiling, not a huge one.',
          ),
        checkInMinutes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            'How often, in minutes, you are sent a check-in while this runs. Omit for the default (an hour). A long wait warrants a longer interval, e.g. a 10-hour wait every 5 hours.',
          ),
        wakeOnMatch: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Regular expression. While the command keeps running, each complete output line matching it wakes this chat with a `[watch]` message carrying the matching lines (batched per few seconds). For a monitor that stays up after an alert, e.g. "^GUARD:". The normal exit message still arrives when it ends. Omit to be woken only on exit.',
          ),
        rerunOnReboot: z
          .boolean()
          .optional()
          .describe(
            'Default true: if this computer reboots while this runs, Patch starts the same command again (same cwd, remaining timeout) and tells you in one line. Set false when running the command twice is not safe.',
          ),
        cwd: z.string().min(1).optional(),
        belongsToGoal: z
          .boolean()
          .describe(
            "True if this belongs to the chat's goal, so the goal is not judged while it runs.",
          ),
      },
    },
    async ({ belongsToGoal, checkInMinutes, ...rest }) =>
      run(contract.watch, {
        body: definedOnly({
          chatId: caller.chatId,
          ...rest,
          ownedByGoal: belongsToGoal,
          checkInSec: checkInMinutes === undefined ? undefined : checkInMinutes * 60,
        }),
      }),
  );

  server.registerTool(
    'patch_watch_list',
    {
      _meta: { blurb: "Lists this chat's background tasks, running and recently finished." },
      description:
        'List every background task THIS chat has running or recently finished — each with its ' +
        'taskId, description, command, status, startedAt, and endedAt/exitCode where it has ended. ' +
        'Use to check on work started with patch_watch without reading its full output.',
      inputSchema: {},
    },
    async () => run(contract.watchList, { query: { chatId: caller.chatId } }),
  );

  server.registerTool(
    'patch_watch_output',
    {
      _meta: { blurb: "Reads a background task's combined stdout+stderr." },
      description:
        "Read a patch_watch task's combined stdout+stderr. Pass `tail` to get only the last N lines " +
        'of a long-running task instead of the whole thing.',
      inputSchema: {
        taskId: z.string().min(1).describe('The taskId returned by patch_watch.'),
        tail: z.number().int().positive().optional(),
      },
    },
    async ({ taskId, tail }) =>
      run(contract.watchOutput, {
        params: { taskId },
        query: definedOnly({ chatId: caller.chatId, tail: tail?.toString() }),
      }),
  );

  server.registerTool(
    'patch_watch_stop',
    {
      _meta: { blurb: 'Kills a running background task outright, its whole process group.' },
      description:
        'Kill a running patch_watch task outright (its whole process group). Idempotent: stopping an ' +
        'already-ended task returns `stopped: false` rather than erroring.',
      inputSchema: { taskId: z.string().min(1).describe('The taskId returned by patch_watch.') },
    },
    async ({ taskId }) =>
      run(contract.watchStop, {
        params: { taskId },
        body: { chatId: caller.chatId },
      }),
  );

  server.registerTool(
    'patch_agent',
    {
      _meta: {
        blurb:
          'Runs a scoped task in a Patch-owned child agent and returns its result directly to this chat.',
      },
      description:
        'Run a scoped sub-task in a Patch-owned child agent. This is the standard subagent tool: ' +
        'the child is invisible outside this chat, inherits this folder/model by default, and its ' +
        'full result returns directly to this parent rather than through patch_send_to. By default ' +
        'the call waits and returns { id, label, status, reply }. Set background: true to return ' +
        'immediately with { id, label }; Patch keeps the child durable and delivers its final result ' +
        'back into this parent when it settles. Multiple calls may run in parallel. Use patch_spawn ' +
        'for an independent user-visible chat and patch_send_to for an existing independent chat. ' +
        'The child follows the shared account order (failing over when an account is spent), ' +
        'whatever account this chat is on; `account` locks it to one account instead (see ' +
        'patch_list_accounts). A waited result names the account the child ran on. ' +
        'Agents will deliver a final report when complete.',
      inputSchema: {
        prompt: z.string().min(1),
        title: z
          .string()
          .min(1)
          .max(60)
          .optional()
          .describe(
            'Short name (a few words) shown in the chat for this agent and its result. Always give one.',
          ),
        model: z.string().min(1).optional(),
        folder: z.string().min(1).optional(),
        account: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Id or label of the stored account to lock the child to (see patch_list_accounts). An account this machine does not hold is refused.',
          ),
        disallowedTools: z
          .array(z.string().min(1))
          .optional()
          .describe('Tool names the child agent must not be allowed to use.'),
        background: z.boolean().optional(),
      },
    },
    async ({ prompt, title, model, folder, account, disallowedTools, background }, extra) => {
      const toolUseId = extra._meta?.['claudecode/toolUseId'];
      return run(contract.delegateStart, {
        body: definedOnly({
          chatId: caller.chatId,
          prompt,
          wait: background !== true,
          callId: typeof toolUseId === 'string' && toolUseId !== '' ? toolUseId : undefined,
          title,
          model,
          folder,
          account,
          disallowedTools,
        }),
      });
    },
  );

  server.registerTool(
    'patch_agent_list',
    {
      _meta: { blurb: 'Lists the child agents this chat started, with their status.' },
      description:
        'List the child agents THIS chat started with patch_agent: each with its id, label, status ' +
        '(running, done, failed, stopped, paused) and what it is waiting on. Only your own children are listed.',
      inputSchema: {},
    },
    async () => run(contract.delegateList, { query: { chatId: caller.chatId } }),
  );

  server.registerTool(
    'patch_agent_send',
    {
      _meta: {
        blurb:
          'Sends a message to one of this chat’s own child agents, mid-run or after it settled.',
      },
      description:
        'Send a message to one of YOUR child agents (the id patch_agent returned), mid-run or after it ' +
        'settled. It is processed as the next turn in that child; with wait: true the call returns its reply, ' +
        'otherwise the reply comes back into this chat when it settles. Refused for an id that is not your own child.',
      inputSchema: {
        id: z.string().min(1).describe('The id patch_agent returned.'),
        message: z.string().min(1),
        wait: z.boolean().optional(),
      },
    },
    async ({ id, message, wait }) =>
      run(contract.delegateSend, {
        body: definedOnly({ chatId: caller.chatId, id, message, wait }),
      }),
  );

  server.registerTool(
    'patch_agent_stop',
    {
      _meta: {
        blurb:
          'Stops one of this chat’s own child agents for good, including anything it is parked on.',
      },
      description:
        'Stop one of YOUR child agents for good: its running turn ends and so do its wakes, watches and ' +
        'anything it is parked on (a spent account included), so it never resumes later. `stopped: false` ' +
        'means it was not yours or had already settled.',
      inputSchema: { id: z.string().min(1).describe('The id patch_agent returned.') },
    },
    async ({ id }) => run(contract.delegateStop, { body: { chatId: caller.chatId, id } }),
  );
}
