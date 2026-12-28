// What a chat may start: a spawned chat, a sub-agent or a watch runs within the starting chat's
// permission mode and folder, and a request narrows them and never widens them. A sub-agent and a
// spawned chat also inherit the starting chat's switched-off tools, and a chat with its shell tool
// off starts no command.
// A person's own terminal starts things without a starting chat and is not subject to this.

import { realpathSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { agentsControlChatsOff } from '@patch/wire';
import type { ChatState, SdkPermissionMode } from '../chatState.js';
import { expandHome } from '../expandHome.js';
import { escapesFolder } from '../pathEscape.js';
import { FolderNotFoundError } from './errors.js';

/**
 * Most confined first. `auto` runs edits and commands unasked unless one looks risky, so it sits
 * above `acceptEdits`, which still asks before every command.
 */
export const PERMISSION_MODES_BY_CONFINEMENT: readonly SdkPermissionMode[] = [
  'plan',
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
];

export type StartAction = 'patch_spawn' | 'patch_agent' | 'patch_watch';

/**
 * The most confined mode a chat can hold and still start each. A watch is a shell command run
 * unasked, and a chat in `plan` runs none.
 */
const MOST_CONFINED_STARTER: Record<StartAction, SdkPermissionMode> = {
  patch_spawn: 'plan',
  patch_agent: 'plan',
  patch_watch: 'default',
};

/** A start the rule refuses, answered as a 403 carrying `code`. */
export class StartRefused extends Error {
  readonly status = 403;
  constructor(
    /** `agents_control_chats_off`: a person can allow it in Settings. `start_exceeds_parent`: nothing can. */
    readonly code: 'agents_control_chats_off' | 'start_exceeds_parent',
    message: string,
  ) {
    super(message);
    this.name = 'StartRefused';
  }
}

export type StartingChat = Pick<
  ChatState,
  'chatId' | 'folder' | 'permissionMode' | 'disabledTools'
>;

export interface StartRequest {
  permissionMode?: SdkPermissionMode | undefined;
  /** Absent: the starting chat's folder. Relative: beneath it. */
  folder?: string | undefined;
  disallowedTools?: readonly string[] | undefined;
  hidden?: boolean | undefined;
  /** The start names another computer: `folder` is a directory there, and the server holds the switch for it. */
  onAnotherHost?: boolean;
}

export interface Start {
  permissionMode: SdkPermissionMode;
  folder: string;
  disallowedTools: string[];
}

/**
 * What `parent` starts when it asks for `request`, or a `StartRefused`.
 * `agentsControlChats` is the account switch of that name, as the host last heard it.
 */
export function startUnder(
  action: StartAction,
  parent: StartingChat,
  request: StartRequest,
  agentsControlChats: boolean,
): Start {
  if (request.hidden) {
    throw new StartRefused(
      'start_exceeds_parent',
      `${action}: a chat cannot start a hidden chat; what it starts is shown to the person.`,
    );
  }
  if (action === 'patch_watch' && parent.disabledTools?.includes('Bash')) {
    throw new StartRefused(
      'start_exceeds_parent',
      `${action}: the shell tool (Bash) is switched off in this chat, so it starts no command: not in a watch, a job or a job's gate. Nothing an agent does changes that.`,
    );
  }
  return {
    permissionMode: modeUnder(action, parent, request.permissionMode),
    folder: request.onAnotherHost
      ? folderThere(action, request.folder)
      : folderUnder(action, parent, request.folder, agentsControlChats),
    disallowedTools: [
      ...new Set([...(parent.disabledTools ?? []), ...(request.disallowedTools ?? [])]),
    ],
  };
}

function modeUnder(
  action: StartAction,
  parent: StartingChat,
  requested: SdkPermissionMode | undefined,
): SdkPermissionMode {
  const held = parent.permissionMode;
  if (held === undefined) throw new Error(`chat ${parent.chatId} carries no permission mode`);
  const rank = (mode: SdkPermissionMode): number => PERMISSION_MODES_BY_CONFINEMENT.indexOf(mode);
  if (rank(held) < rank(MOST_CONFINED_STARTER[action])) {
    throw new StartRefused(
      'start_exceeds_parent',
      `${action}: this chat is in ${held} mode (permission mode '${held}'), which does not run it. Nothing an agent does changes that.`,
    );
  }
  if (requested === undefined) return held;
  if (rank(requested) > rank(held)) {
    throw new StartRefused(
      'start_exceeds_parent',
      `${action}: permission mode '${requested}' is wider than this chat's own '${held}'. Ask for '${held}' or a narrower one, or leave it out.`,
    );
  }
  return requested;
}

function folderThere(action: StartAction, requested: string | undefined): string {
  if (requested === undefined)
    throw new Error(`${action}: a start on another computer names its folder`);
  return requested;
}

function folderUnder(
  action: StartAction,
  parent: StartingChat,
  requested: string | undefined,
  agentsControlChats: boolean,
): string {
  if (requested === undefined) return parent.folder;
  const own = canonical(parent.folder);
  const folder = canonical(resolve(own, expandHome(requested)));
  if (escapesFolder(relative(own, folder)) && !agentsControlChats) {
    throw new StartRefused(
      'agents_control_chats_off',
      agentsControlChatsOff(
        `${action} in ${requested}, outside this chat's folder ${parent.folder},`,
      ),
    );
  }
  return folder;
}

/** The folder with every symlink and `..` resolved, so two spellings of one directory compare equal. */
function canonical(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    throw new FolderNotFoundError(folder);
  }
}

type Started = Pick<ChatState, 'chatId' | 'spawnedByChatId' | 'subagent'>;

const startedBy = (chat: Started | undefined): string | undefined =>
  chat?.spawnedByChatId ?? chat?.subagent?.parentChatId;

/**
 * Whether a chat reaches another on this host: itself, a chat it started, the chat that started
 * it, or any chat once `agentsControlChats` is on. The server's `reach-gate.ts` holds the same
 * rule for what is relayed through it.
 */
export function mayReach(
  callerChatId: string,
  targetChatId: string,
  chatState: { get(chatId: string): Started | undefined },
  agentsControlChats: boolean,
): boolean {
  return (
    agentsControlChats ||
    callerChatId === targetChatId ||
    startedBy(chatState.get(targetChatId)) === callerChatId ||
    startedBy(chatState.get(callerChatId)) === targetChatId
  );
}
