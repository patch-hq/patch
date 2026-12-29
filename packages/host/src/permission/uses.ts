// The wording of what this host's own work needs, where more than one route says the same thing.

import type { ScreenRequest, SensitiveUse } from '@patch/wire';
import type { FastifyRequest } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import { callerOf } from '../control/caller.js';
import { mayOnRelated } from './reach.js';

export type ChatRead = 'recent' | 'history' | 'reply' | 'files' | 'diagnostics';

type Chats = Pick<Daemon, 'chatState' | 'permissionMode'>;

/**
 * What a restricted caller still does in its lineage unasked, its own chat included, as the server has it
 * (`Permissions.whileRestricted`). The third, sending a marked message, is the server's to run.
 */
const whileRestricted = ({ action }: SensitiveUse, chatId: string, daemon: Chats): boolean =>
  action === 'chat.read' || (action === 'chat.stop' && daemon.permissionMode.onlyOutside(chatId));

/** `use`, unless the caller does it to `chatId` unasked, for being related to it. */
export const onChat = (
  req: FastifyRequest,
  chatId: string,
  daemon: Chats,
  use: SensitiveUse,
): SensitiveUse[] => {
  const caller = callerOf(req);
  if (caller.kind === 'host') return [];
  const free =
    mayOnRelated(caller.chatId, chatId, use.action, daemon) &&
    (!daemon.permissionMode.restrictedNow(caller.chatId) || whileRestricted(use, chatId, daemon));
  return free ? [] : [use];
};

/**
 * `use`, which starts a turn in `chatId`: only the chat itself does that unasked here. The server lets a
 * related one, as it does no restricted one.
 */
export const startsTurnIn = (
  req: FastifyRequest,
  chatId: string,
  daemon: Chats,
  use: SensitiveUse,
): SensitiveUse[] => {
  const caller = callerOf(req);
  return caller.kind === 'chat' && caller.chatId !== chatId
    ? [use]
    : onChat(req, chatId, daemon, use);
};

export const chatRead = (chat: string, what: ChatRead): SensitiveUse => ({
  action: 'chat.read',
  subject: { chat, what },
});
export const chatChange = (chat: string, change: string, value?: string): SensitiveUse => ({
  action: 'chat.change',
  subject: { chat, change, ...(value !== undefined ? { value } : {}) },
});
export const chatVoice = (chat: string, what: string): SensitiveUse => ({
  action: 'chat.voice',
  subject: { chat, what },
});
/** What a request to the screens and the TV needs of its own: a change to the TV's bedtime, by a tool or on a call. */
export const bedtimeUse = ({
  bedtimeStart: start,
  bedtimeEnd: end,
}: ScreenRequest): { use?: SensitiveUse } =>
  start === undefined && end === undefined
    ? {}
    : { use: { action: 'account.tv-bedtime', subject: { start, end } } };
export const diagnostics = (computer: string, what: string): SensitiveUse => ({
  action: 'computer.diagnostics',
  subject: { computer, what },
});
