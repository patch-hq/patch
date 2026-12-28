// The wording of what this host's own work needs, where more than one route says the same thing.

import type { SensitiveUse } from '@patch/wire';
import type { FastifyRequest } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import { callerOf } from '../control/caller.js';
import { isRelated } from './reach.js';

export type ChatRead = 'recent' | 'history' | 'reply' | 'files' | 'diagnostics';

type Chats = Pick<Daemon, 'chatState'>;

/** `use`, unless the caller always reaches `chatId`. */
export const onChat = (
  req: FastifyRequest,
  chatId: string,
  daemon: Chats,
  use: SensitiveUse,
): SensitiveUse[] => {
  const caller = callerOf(req);
  return caller.kind === 'host' || isRelated(caller.chatId, chatId, daemon) ? [] : [use];
};

/**
 * `use`, unless `chatId` is the caller itself: for what starts a turn there, which the server lets a related
 * chat do only when no outside content is behind it.
 */
export const startsTurnIn = (
  req: FastifyRequest,
  chatId: string,
  use: SensitiveUse,
): SensitiveUse[] => {
  const caller = callerOf(req);
  return caller.kind === 'host' || caller.chatId === chatId ? [] : [use];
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
export const diagnostics = (computer: string, what: string): SensitiveUse => ({
  action: 'computer.diagnostics',
  subject: { computer, what },
});
