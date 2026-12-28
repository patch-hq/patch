// What a chat may start without a person's leave: within its own permission mode and folder, on this
// computer, shown. Anything else is worked out here as what it needs, and asked by `permission/gate.ts`.
// The starting chat's switched-off tools are off in what it starts, whatever the person allows.
// A person's own terminal starts things without a starting chat and is not subject to this.

import { relative, resolve } from 'node:path';
import type { ActionId, SensitiveUse } from '@patch/wire';
import type { ChatState, SdkPermissionMode } from '../chatState.js';
import { expandHome } from '../expandHome.js';
import { escapesFolder } from '../pathEscape.js';
import { pinFolder, type PinnedFolder } from '../permission/folder.js';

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

const wider = (a: SdkPermissionMode, b: SdkPermissionMode): boolean =>
  PERMISSION_MODES_BY_CONFINEMENT.indexOf(a) > PERMISSION_MODES_BY_CONFINEMENT.indexOf(b);

export type StartKind = 'chat' | 'subagent' | 'watch' | 'job';

/** A command runs unasked, which `plan` does not do: the least it can run under. */
const LEAST_MODE: Record<StartKind, SdkPermissionMode> = {
  chat: 'plan',
  subagent: 'plan',
  watch: 'default',
  job: 'default',
};

export type StartingChat = Pick<
  ChatState,
  'chatId' | 'folder' | 'permissionMode' | 'disabledTools' | 'subagent'
>;

/** Every tool that is off in a chat: what a person switched off, and what a sub-agent was made without. */
export const toolsOffIn = (chat: Pick<ChatState, 'disabledTools' | 'subagent'>): string[] => [
  ...new Set([...(chat.disabledTools ?? []), ...(chat.subagent?.disallowedTools ?? [])]),
];

export interface StartRequest {
  kind: StartKind;
  permissionMode?: SdkPermissionMode | undefined;
  /** Absent: the starting chat's folder. Relative: beneath it. */
  folder?: string | undefined;
  disallowedTools?: readonly string[] | undefined;
  hidden?: boolean | undefined;
  name?: string | undefined;
  /** What it is told, or the command it runs. */
  prompt?: string | undefined;
  /** Another computer's id: `folder` is a directory there. */
  computer?: string | undefined;
}

export interface Start {
  permissionMode: SdkPermissionMode;
  folder: string;
  /** Absent for a folder on another computer, which only that computer can look at. */
  pinned?: PinnedFolder;
  disallowedTools: string[];
  /** What a person must allow first; empty when `parent` may start it as it is. */
  needs: SensitiveUse[];
}

/** What `parent` starts when it asks for `request`, and what that needs. */
export function startUnder(parent: StartingChat, request: StartRequest): Start {
  const { kind, computer } = request;
  const held = parent.permissionMode;
  if (held === undefined) throw new Error(`chat ${parent.chatId} carries no permission mode`);
  const least = LEAST_MODE[kind];
  const permissionMode = request.permissionMode ?? (wider(least, held) ? least : held);

  const own = pinFolder(parent.folder);
  const pinned =
    computer !== undefined
      ? undefined
      : request.folder === undefined
        ? own
        : pinFolder(resolve(own.path, expandHome(request.folder)));
  const folder = pinned?.path ?? request.folder;
  if (folder === undefined) throw new Error(`a ${kind} on another computer names its folder`);

  const about = {
    kind,
    folder,
    ...(computer !== undefined ? { computer } : {}),
    ...(request.prompt ? { prompt: request.prompt } : {}),
  };
  const needs: SensitiveUse[] = [];
  const need = (action: ActionId, extra: object = {}): void => {
    needs.push({ action, subject: { ...about, ...extra } });
  };
  // Only a chat the person is in starts work unasked: what a sub-agent starts is out of their sight.
  if (parent.subagent !== undefined && (kind === 'chat' || kind === 'subagent')) {
    need('start.chat', request.name !== undefined ? { name: request.name } : {});
  }
  if (computer !== undefined) need('start.other-computer');
  else if (escapesFolder(relative(own.path, folder))) need('start.outside-folder');
  if (wider(permissionMode, held)) {
    need('start.wider-mode', { ownMode: held, mode: permissionMode });
  }
  if (request.hidden) need('start.hidden');

  return {
    permissionMode,
    folder,
    ...(pinned !== undefined ? { pinned } : {}),
    disallowedTools: [...new Set([...toolsOffIn(parent), ...(request.disallowedTools ?? [])])],
    needs,
  };
}
