// App items (spec/01 § App items): an app outside Patch ties an item of its own
// to a chat, sends the chat messages about it, and shows what the agent posts.

import { z } from 'zod';
import { DECISION_LIMITS } from './decisions.js';
import { PermissionMode } from './events.js';

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !s.includes('\n'), 'must be one line');
const webAddress = z
  .string()
  .max(2048)
  .refine((s) => /^https?:\/\//.test(s) && URL.canParse(s), 'must be an http(s) address');

/** One of several things a post asks the person to decide. */
export const PostDecision = z
  .object({
    question: line(300),
    options: z
      .array(line(DECISION_LIMITS.options.label))
      .min(DECISION_LIMITS.options.min)
      .max(DECISION_LIMITS.options.max),
    /** More than one option may be chosen. */
    multi: z.boolean().optional(),
  })
  .strict();
export type PostDecision = z.infer<typeof PostDecision>;

/** The parts of a post. Every one is asked for, so a post can be read with nothing else on screen. */
const postParts = {
  about: z.string().trim().min(1).max(400),
  happened: z.string().trim().min(1).max(2000),
  /** What the person is asked to do; null when nothing is. */
  needs: z.string().trim().min(1).max(600).nullable(),
  /** What `needs` comes down to, when it is several separate decisions. */
  decisions: z.array(PostDecision).min(1).max(DECISION_LIMITS.cards).optional(),
  link: webAddress.optional(),
};

/** `patch_post`, as the agent calls it. */
export const AppPostBody = z
  .object({ item: z.string().min(1).optional(), ...postParts })
  .strict()
  .refine((p) => p.decisions === undefined || p.needs !== null, {
    path: ['needs'],
    message: 'must say in one line what is asked when there are decisions',
  });
export type AppPostBody = z.infer<typeof AppPostBody>;

export const AppPost = z.object({ id: z.string(), at: z.number(), ...postParts });
export type AppPost = z.infer<typeof AppPost>;

/**
 * `pending`: it waits for the person. `active`: the agent is working, or something is due to wake it.
 * `done`: the agent has stopped.
 */
export const AppItemState = z.enum(['pending', 'active', 'done']);
export type AppItemState = z.infer<typeof AppItemState>;

/** An item as its app reads it. */
export const AppItemView = z.object({
  id: z.string(),
  chatId: z.string(),
  title: z.string(),
  url: z.string().optional(),
  state: AppItemState,
  /** When the chat last did something; null for a chat that is gone. */
  lastActiveAt: z.number().nullable(),
  /** Opens the chat in Patch; null on a server with no address of its own. */
  chatUrl: z.string().nullable(),
  /** Oldest first. */
  posts: z.array(AppPost),
});
export type AppItemView = z.infer<typeof AppItemView>;

export const APP_ITEM_TITLE_MAX = 300;

/** `PUT /api/app/items/:id`: tie an item to a chat, or change one already tied. */
export const AppItemTie = z
  .object({
    chatId: z.string().min(1),
    title: line(APP_ITEM_TITLE_MAX),
    url: webAddress.optional(),
  })
  .strict();
export type AppItemTie = z.infer<typeof AppItemTie>;

const words = {
  message: z.string().trim().min(1).max(100_000),
  /** The person wrote these words in the app: the chat takes them as the person's own. Needs `sendsAsUser`. */
  byUser: z.boolean().optional(),
};

/** `POST /api/app/items/:id/start`: start a chat for an item. Needs `startsChats`. */
export const AppItemStart = z
  .object({
    title: line(APP_ITEM_TITLE_MAX),
    url: webAddress.optional(),
    ...words,
    hostId: z.string().min(1),
    folder: z.string().min(1),
    /** The account's default model when it names none. */
    model: z.string().min(1).optional(),
    /** Always said: the host's own default may stop on a question nobody is there to answer. */
    permissionMode: PermissionMode,
    hidden: z.boolean().optional(),
    /** The app tells the person about this chat, so Patch notifies them of nothing in it. */
    quiet: z.boolean().optional(),
  })
  .strict();
export type AppItemStart = z.infer<typeof AppItemStart>;

/** `POST /api/app/items/:id/messages`. */
export const AppItemMessage = z
  .object({
    ...words,
    /** The app's own id for the message: sent again, it is not delivered twice. */
    id: z.string().min(1).max(200).optional(),
  })
  .strict();

/** `POST /api/apps`. */
export const ConnectedAppCreate = z
  .object({
    name: line(60),
    updateUrl: webAddress.optional(),
    /** The app may send messages as the person's own (`byUser`). */
    sendsAsUser: z.boolean().optional(),
    /** The app may start chats on the person's computers, and stop the ones it started. */
    startsChats: z.boolean().optional(),
  })
  .strict();
export type ConnectedAppCreate = z.infer<typeof ConnectedAppCreate>;

/** A connected app as Settings shows it. The key is answered once, when it is made. */
export const ConnectedApp = z.object({
  id: z.string(),
  name: z.string(),
  updateUrl: z.string().optional(),
  sendsAsUser: z.boolean().optional(),
  startsChats: z.boolean().optional(),
  createdAt: z.number(),
  lastUsedAt: z.number().optional(),
  items: z.number(),
  /** Why the last update did not reach `updateUrl`. */
  updateError: z.string().optional(),
});
export type ConnectedApp = z.infer<typeof ConnectedApp>;
