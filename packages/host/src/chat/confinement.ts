// What a chat may start without a person's leave: within its own permission mode and folder, on this
// computer, shown. Anything else is worked out here as what it needs, and asked by `permission/gate.ts`.
// The starting chat's switched-off tools are off in what it starts, whatever the person allows, and a
// chat with its shell tool off starts no command.
// A person's own terminal starts things without a starting chat and is not subject to this.

import { relative, resolve } from 'node:path';
import { isWiderMode } from '@patch/wire';
import type { Use } from '@patch/wire/access';
import type { ChatState, SdkPermissionMode } from '../chatState.js';
import { expandHome } from '../expandHome.js';
import { refuse } from '../control/refusal.js';
import { escapesFolder } from '../pathEscape.js';
import { pinFolder, type PinnedFolder } from '../permission/folder.js';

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
  'chatId' | 'folder' | 'model' | 'permissionMode' | 'disabledTools' | 'subagent'
>;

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
  goal?: string | undefined;
  /** The rest of the job that starts it, as its card says it. */
  job?: string | undefined;
  /** What a chat runs on: the model asked for, or the one it gets. A command has none: it runs as its chat's do. */
  model?: string | undefined;
  /** The id of the signed-in account it is locked to. */
  preferredAccountId?: string | undefined;
  /** Outside content started the turn that asks. */
  restricted?: boolean | undefined;
  /** A watch's own terms. */
  watch?: { timeoutSec: number; wakeOnMatch?: string; rerunOnReboot: boolean } | undefined;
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
  needs: Use[];
}

/** Throws for a chat whose shell tool a person switched off: no approval turns it back on. */
export function assertShellOn(chat: Pick<ChatState, 'disabledTools'>): void {
  if (chat.disabledTools?.includes('Bash')) {
    throw refuse(
      403,
      'start_exceeds_parent',
      "the shell tool (Bash) is switched off in this chat, so it starts no command: not in a watch, a job or a job's gate. Nothing an agent does changes that.",
    );
  }
}

/** What `parent` starts when it asks for `request`, and what that needs. */
export function startUnder(parent: StartingChat, request: StartRequest): Start {
  const { kind, computer } = request;
  const isCommand = kind === 'watch' || kind === 'job';
  const { permissionMode: mode, model } = parent;
  if (mode === undefined) throw new Error(`chat ${parent.chatId} carries no permission mode`);
  if (isCommand) assertShellOn(parent);
  const held = { mode, model };
  const least = { mode: LEAST_MODE[kind], model };
  const permissionMode = request.permissionMode ?? (isWiderMode(least, held) ? least : held).mode;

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
    ...(request.name !== undefined ? { name: request.name } : {}),
    folder,
    mode: permissionMode,
    ...(computer !== undefined ? { computer } : {}),
    ...(request.prompt ? { prompt: request.prompt } : {}),
    ...(request.goal ? { goal: request.goal } : {}),
    ...(request.job ? { job: request.job } : {}),
    ...(request.model !== undefined ? { model: request.model } : {}),
    ...(request.preferredAccountId !== undefined ? { account: request.preferredAccountId } : {}),
    ...request.watch,
  };
  // Only a chat the person is in starts work unasked: what a sub-agent starts is out of their sight.
  const outOfSight = parent.subagent !== undefined && (kind === 'chat' || kind === 'subagent');
  // Outside content does not choose who is sent the work, or whose credit it spends.
  const choosesAccount = request.restricted && request.preferredAccountId !== undefined;
  const wider = isWiderMode(
    { mode: permissionMode, model: isCommand ? model : request.model },
    held,
  );
  const asked =
    outOfSight ||
    choosesAccount ||
    computer !== undefined ||
    (computer === undefined && escapesFolder(relative(own.path, folder))) ||
    wider ||
    request.hidden;
  const needs: Use[] = asked
    ? [
        {
          request: 'chat.start',
          subject: {
            ...about,
            ...(wider ? { ownMode: mode } : {}),
            ...(request.hidden ? { hidden: true } : {}),
          },
        },
      ]
    : [];

  return {
    permissionMode,
    folder,
    ...(pinned !== undefined ? { pinned } : {}),
    disallowedTools: [
      ...new Set([...(parent.disabledTools ?? []), ...(request.disallowedTools ?? [])]),
    ],
    needs,
  };
}
