// A transcript line: one thing Patch or the agent layer says in a chat that is
// not a person's message or the agent's reply (spec/03 § System lines).
//
// The host writes it typed, on the `chat.message` that records the event
// (`ChatMessageEvent.line`). Every surface words it from `describeLine`, so a
// line reads the same on the web, on a phone and in a test. Records written
// before the field carry the same facts as separate fields or as text; the fold
// reads them through `lineOf` (rows/lineOf.ts) and nothing else does.

import { z } from 'zod';
import { parseCallReply } from './chat-send.js';
import { WebhookDelivery } from './webhook-delivery.js';
import { GoalLineFields, GoalTriggerKind } from './goals.js';
import { PermissionMode } from './permission-mode.js';

const count = z.number().int().nonnegative();

/** What started a turn the chat did not get from a person (`trigger` lines). */
export const TriggerSource = z.enum([
  'job',
  'wake',
  'watch',
  'todo',
  'hook',
  'goal',
  'user_done',
  'user_rejected',
  'pad',
  'finished_chats',
  'automated',
]);
export type TriggerSource = z.infer<typeof TriggerSource>;

export const SystemLine = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('compaction'),
      trigger: z.enum(['auto', 'manual']),
      preTokens: count,
      postTokens: count.optional(),
      durationMs: count.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('approval_mode'),
      mode: PermissionMode,
      /** Claude Code made the change itself rather than the mode control. */
      automatic: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('provider_switch'),
      harness: z.string().min(1),
      model: z.string().min(1),
      seededMessages: count,
    })
    .strict(),
  z.object({ type: z.literal('linked_chat'), chatId: z.string().min(1) }).strict(),
  z.object({ type: z.literal('session_gone') }).strict(),
  z
    .object({
      type: z.literal('host_offline'),
      hostName: z.string().min(1),
      from: count,
      to: count,
    })
    .strict(),
  z
    .object({
      type: z.literal('account_switch'),
      from: z.string().min(1),
      to: z.string().min(1),
      until: z.number().int().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('trigger'),
      source: TriggerSource,
      /** Who or what: hook names, the judge's reason, the wake's note. Clipped when drawn. */
      detail: z.string().optional(),
      /** A goal turn only: which step of the goal started it. Present on every new record; such a turn draws no row of its own, the `goal` line beside it does. */
      step: GoalTriggerKind.optional(),
      /**
       * A `job` turn only: a chat's subscription or watch delivering a webhook request. Who sent it
       * and the line the chat gave, so the row is drawn from this and not from the text (spec/08 §
       * Subscriptions). An older client drops a line with a key it does not know and draws the job
       * fire from `jobTrigger` and the text.
       */
      webhook: WebhookDelivery.optional(),
      /** What the agent was sent. */
      body: z.string(),
    })
    .strict(),
  /** A goal starting, being checked, met or ruled impossible (spec/04 § Goals). */
  GoalLineFields.extend({ type: z.literal('goal') }).strict(),
  /** Old records only: nothing writes an appeal row any more. */
  z
    .object({
      type: z.literal('goal_appeal'),
      result: z.enum(['appealed', 'accepted', 'rejected']),
      reason: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('background_task'),
      task: z.enum(['command', 'agent']),
      description: z.string(),
      /** How it ended: `completed`, `failed`, `stopped`, or `ended` when the wording was not one we read. */
      status: z.string(),
      exitCode: z.number().int().nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('agent_returned'),
      title: z.string(),
      /** The child chat's id: the spawn tool row it belongs to. */
      id: z.string(),
      reply: z.string(),
    })
    .strict(),
  z.object({ type: z.literal('call'), text: z.string() }).strict(),
  z
    .object({
      type: z.literal('call_reply'),
      chatId: z.string().nullable(),
      title: z.string(),
      text: z.string(),
      failed: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal('note'), label: z.string(), text: z.string() }).strict(),
  /** Patch said something with no further structure; `text` is all there is. */
  z.object({ type: z.literal('notice'), text: z.string() }).strict(),
  /**
   * A chat asked to subscribe to a webhook it has no access to (spec/08 § Chat
   * access). The subscription is `jobId`, made but switched off; the card
   * answers it with `POST /api/webhook-subscriptions/<jobId>/allow|deny`, and
   * `GET /api/webhook-subscriptions/<jobId>` says whether it still waits.
   * Older clients drop a line they do not know and show the message's text.
   */
  z
    .object({
      type: z.literal('webhook_subscription'),
      jobId: z.string().min(1),
      /** The one line the chat gave for what it waits for. */
      name: z.string(),
      /** What it listens on: the webhook's or group's name. */
      target: z.string(),
      targetKind: z.enum(['webhook', 'group']),
    })
    .strict(),
]);
export type SystemLine = z.infer<typeof SystemLine>;
export type SystemLineOf<T extends SystemLine['type']> = Extract<SystemLine, { type: T }>;

/** The typed line for a call note's words: a reply from another chat, or the call's own line. */
export function callNoteLine(text: string): SystemLineOf<'call' | 'call_reply'> {
  const reply = parseCallReply(text);
  return reply ? { type: 'call_reply', ...reply } : { type: 'call', text };
}
