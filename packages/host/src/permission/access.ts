// What an agent's own tool is asked as: one of the list's requests, so a surface draws its card and the levels it can be
// allowed at the same way as any other. The tool's own name and arguments stay on the request for an app that draws them.

import { SCREEN_CONTROL_TOOL } from '@patch/wire';
import {
  cardOf,
  levelsOf,
  type AccessCard,
  type LevelOffer,
  type RequestId,
} from '@patch/wire/access';

const NONE = { chat: () => undefined, computer: () => undefined, account: () => undefined };

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'fileChange']);
const COMMANDS = new Set(['Bash', 'BashOutput', 'commandExecution', 'shell', 'execute']);
const WEB = new Set(['WebFetch', 'WebSearch']);

const requestOf = (tool: string): RequestId | undefined =>
  tool === 'AskUserQuestion'
    ? undefined
    : tool === SCREEN_CONTROL_TOOL
      ? 'screen.use'
      : tool === 'ExitPlanMode'
        ? 'plan.start'
        : EDITS.has(tool)
          ? 'edit.file'
          : COMMANDS.has(tool)
            ? 'command.run'
            : WEB.has(tool)
              ? 'web.open'
              : 'tool.use';

/** The card and levels for `tool`; nothing for the agent's own question, which is not a request for access. */
export function accessOf(
  tool: string,
  { restricted, hostId }: { restricted: boolean; hostId: string },
): { access: AccessCard; levels: LevelOffer[] } | undefined {
  const request = requestOf(tool);
  if (request === undefined) return undefined;
  const use = {
    request,
    subject:
      request === 'plan.start' ? {} : request === 'screen.use' ? { computer: hostId } : { tool },
  };
  return {
    access: cardOf([use], NONE),
    levels: levelsOf([use], { restricted, job: false }),
  };
}
