// What an agent's own tool is asked as: one of the list's requests, so a surface draws its card and the levels it can be
// allowed at the same way as any other. The tool's own name and arguments stay on the request for an app that draws them.

import { SCREEN_CONTROL_TOOL, connectedToolOf } from '@patch/wire';
import {
  cardOf,
  levelsOf,
  type AccessCard,
  type LevelOffer,
  type RequestId,
} from '@patch/wire/access';

const NONE = { chat: () => undefined, computer: () => undefined, account: () => undefined };

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'fileChange']);
const COMMANDS = new Set([
  'Bash',
  'BashOutput',
  'KillShell',
  'KillBash',
  'commandExecution',
  'shell',
  'execute',
]);
const WEB = new Set(['WebFetch', 'WebSearch']);

/** The families of an agent's own tools that a chat can be let do as a whole. */
export type Family = 'command.run' | 'edit.file' | 'web.open';
const FAMILIES: readonly string[] = ['command.run', 'edit.file', 'web.open'];
/** What a level for this chat is keyed by, when it is the request itself. */
const BY_REQUEST: readonly string[] = [...FAMILIES, 'screen.use'];

/** `family`: what a provider says the tool is, where its names are the agent's own. */
const requestOf = (tool: string, family?: Family): RequestId | undefined =>
  tool === 'AskUserQuestion'
    ? undefined
    : tool === SCREEN_CONTROL_TOOL
      ? 'screen.use'
      : tool === 'ExitPlanMode'
        ? 'plan.start'
        : (family ??
          (EDITS.has(tool)
            ? 'edit.file'
            : COMMANDS.has(tool)
              ? 'command.run'
              : WEB.has(tool)
                ? 'web.open'
                : 'tool.use'));

/**
 * What a chat's level for this tool is keyed by, as wide as the words of the level: the request for a command, a file
 * change or a web page, and the connected server's identity for one of its tools. Nothing where the host cannot say:
 * then no level is offered, and none is narrowed to fit.
 */
export function levelKeyOf(
  tool: string,
  chatId: string,
  host: { mcpIdentity(chatId: string, server: string): string | undefined },
  family?: Family,
): string | undefined {
  const request = requestOf(tool, family);
  if (request !== undefined && BY_REQUEST.includes(request)) return request;
  const connected = request === 'tool.use' ? connectedToolOf(tool) : undefined;
  const identity = connected && host.mcpIdentity(chatId, connected.name);
  return identity ? `tool.use:${identity}` : undefined;
}

/** The card and levels for `tool`; nothing for the agent's own question, which is not a request for access. */
export function accessOf(
  tool: string,
  {
    restricted,
    hostId,
    grantable,
    family,
  }: { restricted: boolean; hostId: string; grantable: boolean; family?: Family },
): { access: AccessCard; levels: LevelOffer[] } | undefined {
  const request = requestOf(tool, family);
  if (request === undefined) return undefined;
  const connected = connectedToolOf(tool);
  const use = {
    request,
    subject:
      request === 'plan.start'
        ? {}
        : request === 'screen.use'
          ? { computer: hostId }
          : request === 'tool.use'
            ? {
                tool: connected ? `${connected.server}: ${connected.action}` : tool,
                server: connected?.server ?? tool,
              }
            : { tool },
  };
  const asksForLevel = request === 'tool.use' || FAMILIES.includes(request);
  return {
    access: cardOf([use], NONE),
    levels: asksForLevel && !grantable ? [] : levelsOf([use], { restricted, job: false }),
  };
}
