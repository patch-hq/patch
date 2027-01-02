// App items (spec/01 § App items): an app outside Patch ties an item of its own
// to a chat, sends the chat messages about it, and shows what the agent posts.

import { z } from 'zod';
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

const POST_LIMITS = { decisions: 10, options: { min: 2, max: 8 } } as const;

/** What the person said to one decision: an option, words of their own, or both. */
const answerParts = {
  option: line(200).optional(),
  text: z.string().trim().min(1).max(4000).optional(),
};

/** One thing a post asks the person to decide. Without `options` it is answered in words. */
const decisionParts = {
  question: line(300),
  options: z.array(line(200)).min(POST_LIMITS.options.min).max(POST_LIMITS.options.max).optional(),
};
export const PostDecisionInput = z.object(decisionParts).strict();

export const PostDecision = z.object({
  id: z.string(),
  ...decisionParts,
  /** `id` is the app's own for the request that gave it. */
  answer: z.object({ id: z.string(), ...answerParts }).optional(),
});
export type PostDecision = z.infer<typeof PostDecision>;

const postParts = {
  about: z.string().trim().min(1).max(400),
  happened: z.string().trim().min(1).max(2000),
  /** Background an app may keep folded away. */
  context: z.string().trim().min(1).max(10_000).optional(),
  link: webAddress.optional(),
};

/** `patch_post`, as the agent calls it. */
export const AppPostBody = z
  .object({
    item: z.string().min(1).optional(),
    ...postParts,
    /** The one thing the person is asked to do; null when nothing is. */
    needs: z.string().trim().min(1).max(600).nullable().optional(),
    decisions: z.array(PostDecisionInput).min(1).max(POST_LIMITS.decisions).optional(),
  })
  .strict();
export type AppPostBody = z.infer<typeof AppPostBody>;

/** A post that asks for nothing is a result. */
export const AppPost = z.object({
  id: z.string(),
  at: z.number(),
  ...postParts,
  /** What it asks in words: for one with decisions that says nothing else, their questions. */
  needs: z.string().nullable(),
  decisions: z.array(PostDecision).optional(),
});
export type AppPost = z.infer<typeof AppPost>;

/**
 * `pending`: it waits for the person. `active`: the agent is working, or something is due to wake it.
 * `offline`: the chat's computer went away before the work ended, and it can carry on when the computer is back.
 * `done`: the agent has stopped.
 */
export const AppItemState = z.enum(['pending', 'active', 'offline', 'done']);
export type AppItemState = z.infer<typeof AppItemState>;

/**
 * How the work of a `done` item ended. `finished`: the agent's last post was a result. `stopped`: it ended without
 * one. `failed`: its turn failed.
 */
export const AppItemEnded = z.object({
  how: z.enum(['finished', 'stopped', 'failed']),
  reason: z.string().optional(),
});
export type AppItemEnded = z.infer<typeof AppItemEnded>;

/** A longer last message is cut to this, ending in an ellipsis. */
export const APP_ITEM_MESSAGE_MAX = 4000;

/** An item as its app reads it. */
export const AppItemView = z.object({
  id: z.string(),
  chatId: z.string(),
  title: z.string(),
  url: z.string().optional(),
  state: AppItemState,
  /** Null until it is `done`. */
  ended: AppItemEnded.nullable(),
  /** When the chat last did something; null for a chat that is gone. */
  lastActiveAt: z.number().nullable(),
  /** The latest message the agent wrote in the chat, in markdown; null when there is none or the chat is gone. */
  lastMessage: z.object({ text: z.string(), at: z.number().nullable() }).nullable(),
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

const message = z.string().trim().min(1).max(100_000);

/** `GET /api/app/options`: what a chat can be started with. Needs `startsChats`. */
export const AppOptions = z.object({
  hosts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      online: z.boolean(),
      folders: z.array(z.string()),
    }),
  ),
  models: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type AppOptions = z.infer<typeof AppOptions>;

/** `POST /api/app/items/:id/start`: start a chat for an item. Needs `startsChats`. */
export const AppItemStart = z
  .object({
    title: line(APP_ITEM_TITLE_MAX),
    url: webAddress.optional(),
    message,
    host: z.string().min(1),
    folder: z.string().min(1),
    /** The account's default model when it names none. */
    model: z.string().min(1).optional(),
    /** `auto` when it names none, as for a job: a host's own default may stop on a question nobody is there to answer. */
    permissionMode: PermissionMode.default('auto'),
    hidden: z.boolean().optional(),
  })
  .strict();
export type AppItemStart = z.infer<typeof AppItemStart>;

/** `POST /api/app/items/:id/messages`. */
export const AppItemMessage = z
  .object({
    message,
    /** The person wrote these words in the app: the chat takes them as the person's own. Needs `sendsAsUser`. */
    byUser: z.boolean().optional(),
    /** The app's own id for the message: sent again, it is not delivered twice. */
    id: z.string().min(1).max(200).optional(),
  })
  .strict();

/** `POST /api/app/items/:id/answers`: the person's answers to decisions of one post. Needs `sendsAsUser`. */
export const AppItemAnswers = z
  .object({
    postId: z.string().min(1),
    answers: z
      .array(
        z
          .object({ decisionId: z.string().min(1), ...answerParts })
          .strict()
          .refine((a) => a.option !== undefined || a.text !== undefined, 'needs an option or text'),
      )
      .min(1)
      .max(POST_LIMITS.decisions)
      .refine(
        (all) => new Set(all.map((a) => a.decisionId)).size === all.length,
        'one answer to a decision',
      ),
    /** The app's own id for the request: sent again, it does nothing. */
    id: z.string().min(1).max(200),
  })
  .strict();
export type AppItemAnswers = z.infer<typeof AppItemAnswers>;

/** `POST /api/apps`. */
export const ConnectedAppCreate = z
  .object({
    name: line(60),
    updateUrl: webAddress.optional(),
    /** The app may send messages as the person's own (`byUser`). */
    sendsAsUser: z.boolean().optional(),
    /** The app may start chats on the person's computers, and stop the ones it started. */
    startsChats: z.boolean().optional(),
    /** The app may read its items' chats over A2A. */
    usesA2a: z.boolean().optional(),
  })
  .strict();
export type ConnectedAppCreate = z.infer<typeof ConnectedAppCreate>;

/** `PATCH /api/apps/:id`: what can be changed once an app is connected. */
export const ConnectedAppChange = z.object({ usesA2a: z.boolean() }).strict();
export type ConnectedAppChange = z.infer<typeof ConnectedAppChange>;

/** A connected app as Settings shows it. The key is answered once, when it is made. */
export const ConnectedApp = z.object({
  id: z.string(),
  name: z.string(),
  updateUrl: z.string().optional(),
  sendsAsUser: z.boolean().optional(),
  startsChats: z.boolean().optional(),
  usesA2a: z.boolean().optional(),
  createdAt: z.number(),
  lastUsedAt: z.number().optional(),
  items: z.number(),
  /** Why the last update did not reach `updateUrl`. */
  updateError: z.string().optional(),
});
export type ConnectedApp = z.infer<typeof ConnectedApp>;
