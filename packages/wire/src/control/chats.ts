import { z } from 'zod';
import { route } from './route.js';

const ChatParams = z.object({ id: z.string() });
const ok = z.object({ ok: z.boolean() });

/** Distinct folders of this host's own chats, and the subdirectories `path` is part way through naming. */
export const chatsFolders = route({
  method: 'GET',
  path: '/chats/folders',
  query: z.object({ path: z.string().optional() }),
  result: z.object({ recents: z.array(z.string()), completions: z.array(z.string()) }),
});

/** Chats this host could not load at all. */
export const chatsUnreadable = route({
  method: 'GET',
  path: '/chats/unreadable',
  result: z.object({
    unreadable: z.array(z.object({ chatId: z.string(), path: z.string(), error: z.string() })),
  }),
});

export const chatStop = route({
  method: 'POST',
  path: '/chats/:id/stop',
  params: ChatParams,
  result: ok,
});

/** `resumed: false` means nothing was parked; absent from a server too old to say for a chat on another host. */
export const chatResumeNow = route({
  method: 'POST',
  path: '/chats/:id/resume-now',
  params: ChatParams,
  result: z.object({ ok: z.boolean(), resumed: z.boolean().optional() }),
});

/** `continued: false` means the chat had not failed. */
export const chatContinueTurn = route({
  method: 'POST',
  path: '/chats/:id/continue-turn',
  params: ChatParams,
  result: z.object({ ok: z.boolean(), continued: z.boolean() }),
});

/** Body `{archived?: boolean}`, default archive; the host does not validate it. Every archive is answered as the server answers: `{ok, cancelled?}`, naming the pending work the archive stopped. */
export const chatArchive = route({
  method: 'POST',
  path: '/chats/:id/archive',
  params: ChatParams,
  result: z.unknown(),
});

/** Body `{model: string}`; the chat's host refuses an unknown model itself. `queued`: it is away, and decides when it is back. */
export const chatModel = route({
  method: 'POST',
  path: '/chats/:id/model',
  params: ChatParams,
  result: z.object({
    ok: z.boolean(),
    chatId: z.string().optional(),
    model: z.string().optional(),
    queued: z.boolean().optional(),
  }),
});

/** Body `{disabled?: boolean}`, default true; the host does not validate it. */
export const chatDisable = route({
  method: 'POST',
  path: '/chats/:id/disable',
  params: ChatParams,
  result: ok,
});

/** Body `{snoozedUntil: number | null}`: an absolute ms epoch, or null to unsnooze. */
export const chatSnooze = route({
  method: 'POST',
  path: '/chats/:id/snooze',
  params: ChatParams,
  result: ok,
});

/** Removes meta.json entries for chats Claude Code has lost. */
export const hostClean = route({
  method: 'POST',
  path: '/clean',
  result: z.object({ removed: z.array(z.string()) }),
});
