// The wording of what this host's own work needs, where more than one route says the same thing.

import { DEFAULT_BEDTIME_END, type ScreenRequest, type TimerRequest } from '@patch/wire';
import type { Use } from '@patch/wire/access';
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
const whileRestricted = ({ request }: Use, chatId: string, daemon: Chats): boolean =>
  request === 'chat.read' || (request === 'chat.stop' && daemon.permissionMode.onlyOutside(chatId));

/** `use`, unless the caller does it to `chatId` unasked, for being related to it. */
export const onChat = (req: FastifyRequest, chatId: string, daemon: Chats, use: Use): Use[] => {
  const caller = callerOf(req);
  if (caller.kind === 'host') return [];
  const free =
    mayOnRelated(caller.chatId, chatId, use.request, daemon) &&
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
  use: Use,
): Use[] => {
  const caller = callerOf(req);
  return caller.kind === 'chat' && caller.chatId !== chatId
    ? [use]
    : onChat(req, chatId, daemon, use);
};

export const chatRead = (chat: string, what: ChatRead): Use => ({
  request: 'chat.read',
  subject: { chat, what },
});
export const chatChange = (chat: string, change: string, value?: string): Use => ({
  request: 'chat.change',
  subject: { chat, change, ...(value !== undefined ? { value } : {}) },
});
export const chatVoice = (chat: string, change: string): Use => ({
  request: 'call.change',
  subject: { chat, change },
});
/** What a request to the screens and the TV needs of its own: a change to the TV's bedtime, by a tool or on a call. */
export const bedtimeUse = ({
  bedtimeStart: start,
  bedtimeEnd: end,
}: ScreenRequest): { use?: Use } =>
  start === undefined && end === undefined
    ? {}
    : {
        use: {
          request: 'device.show',
          subject: {
            screen: 'TV',
            shows:
              start === undefined
                ? 'Move its bedtime'
                : `Bedtime from ${start} to ${end === null ? DEFAULT_BEDTIME_END : end}`,
          },
        },
      };
export const diagnostics = (computer: string, what: string): Use => ({
  request: 'computers.see',
  subject: { computer, what },
});

const said = (...parts: Array<string | number | undefined>): string =>
  parts.filter((p) => p !== undefined && p !== '').join(' ');

/** What a request to the screens and the TV asks a person about, as a use of the devices: a change, never a read. */
export const screenUse = (req: ScreenRequest): { use?: Use } => {
  const bedtime = bedtimeUse(req);
  if (bedtime.use !== undefined || req.action === 'tv_limits') return bedtime;
  const screen = req.action.startsWith('tv_') ? 'TV' : (req.screen ?? 'A screen');
  const shows: Partial<Record<ScreenRequest['action'], string>> = {
    tv_open: said('Open', req.target),
    tv_control: said(req.command, req.value),
    tv_show: req.note ?? 'A page',
    show: req.title ?? 'A page',
    update: said('Change', req.page ?? 'a page'),
    remove: said('Take off', req.page ?? 'a page'),
    show_card: req.text ?? 'A card',
    dismiss_card: 'Take off a card',
  };
  const what = shows[req.action];
  return what === undefined
    ? {}
    : { use: { request: 'device.show', subject: { screen, shows: what } } };
};

/** A timer is set on a phone, a speaker or a TV: changing one is the devices', listing them is not. */
export const timerUse = (req: TimerRequest): { use?: Use } =>
  req.action === 'list'
    ? {}
    : {
        use: {
          request: 'device.phone',
          subject: {
            does: said(
              `${req.action[0]!.toUpperCase()}${req.action.slice(1)} a timer`,
              req.label ?? req.timer,
            ),
          },
        },
      };

export const phoneUse = (command: string): Use => ({
  request: 'device.phone',
  subject: { does: `Control the phone: ${command}` },
});

export const speakUse = (says: string): Use => ({
  request: 'device.speak',
  subject: { device: 'The speakers', says },
});
