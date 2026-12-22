// What a chat may start: a spawned chat, a sub-agent or a watch runs with the starting chat's
// permission mode, folder and switched-off tools. A request narrows them and never widens them.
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
  'chatId' | 'folder' | 'permissionMode' | 'disabledTools' | 'subagent'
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
  return {
    permissionMode: modeUnder(action, parent, request.permissionMode),
    folder: request.onAnotherHost
      ? folderThere(action, request.folder)
      : folderUnder(action, parent, request.folder, agentsControlChats),
    disallowedTools: [
      ...new Set([
        ...(parent.disabledTools ?? []),
        ...(parent.subagent?.disallowedTools ?? []),
        ...(request.disallowedTools ?? []),
      ]),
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
  if (requested === undefined) return held;
  const rank = (mode: SdkPermissionMode): number => PERMISSION_MODES_BY_CONFINEMENT.indexOf(mode);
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
