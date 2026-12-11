import { z } from 'zod';
import { ReminderEvery } from '@patch/wire';
import { route } from './route.js';

/** The MCP child bakes `chatId` from PATCH_CHAT_ID, so a tool call only ever acts on its OWN chat. `goal: null` clears the goal, as a bare `/goal` does. */
const GoalSetBody = z
  .object({
    chatId: z.string().min(1),
    goal: z.string().min(1).nullable(),
    then: z.array(z.string().min(1)).max(50).optional(),
    remindEvery: ReminderEvery.nullable().optional(),
    checkInEvery: ReminderEvery.nullable().optional(),
  })
  .strict();

// The agent's claim for the goal judge to test, never a bare clear.
const GoalFinishBody = z
  .object({
    chatId: z.string().min(1),
    verdict: z.enum(['met', 'impossible']),
    reason: z.string().min(1),
  })
  .strict();

// The agent disputes the latest goal ruling; the judge checks the evidence and answers.
const GoalAppealBody = z
  .object({
    chatId: z.string().min(1),
    verdict: z.enum(['met', 'blocked', 'waiting', 'impossible']),
    argument: z.string().min(1),
    evidence: z
      .array(
        z
          .object({
            kind: z.enum(['skill_step', 'user_message', 'file', 'tool_result']),
            where: z.string().min(1),
            quote: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

/** `chatId` is the parent: a delegate is always created under the chat that asked. */
const DelegateStartBody = z
  .object({
    chatId: z.string().min(1),
    prompt: z.string().min(1),
    title: z.string().min(1).max(60).optional(),
    model: z.string().min(1).optional(),
    folder: z.string().min(1).optional(),
    account: z.string().min(1).optional(),
    disallowedTools: z.array(z.string().min(1)).optional(),
    wait: z.boolean().optional(),
    callId: z.string().min(1).optional(),
  })
  .strict();

const DelegateSendBody = z
  .object({
    chatId: z.string().min(1),
    id: z.string().min(1),
    message: z.string().min(1),
    wait: z.boolean().optional(),
  })
  .strict();

const DelegateListQuery = z.object({ chatId: z.string().min(1) }).strict();

const DelegateStopBody = z.object({ chatId: z.string().min(1), id: z.string().min(1) }).strict();

const answer = z.object({ ok: z.boolean() }).passthrough();
const delegateAnswer = z.object({ id: z.string() }).passthrough();

export const goalSet = route({
  method: 'POST',
  path: '/internal/goal',
  body: GoalSetBody,
  result: z.object({ ok: z.boolean(), goal: z.string().nullable() }),
});

export const goalFinish = route({
  method: 'POST',
  path: '/internal/goal/finish',
  body: GoalFinishBody,
  result: answer,
});

export const goalAppeal = route({
  method: 'POST',
  path: '/internal/goal/appeal',
  body: GoalAppealBody,
  result: answer,
});

export const goalGet = route({
  method: 'GET',
  path: '/internal/goal',
  query: z.object({ chatId: z.string() }),
  result: answer,
});

export const delegateStart = route({
  method: 'POST',
  path: '/internal/delegate',
  body: DelegateStartBody,
  result: delegateAnswer.extend({ label: z.string() }),
});

export const delegateSend = route({
  method: 'POST',
  path: '/internal/delegate/send',
  body: DelegateSendBody,
  result: delegateAnswer,
});

export const delegateList = route({
  method: 'GET',
  path: '/internal/delegate',
  query: DelegateListQuery,
  result: z.object({ delegates: z.array(z.unknown()) }),
});

export const delegateStop = route({
  method: 'POST',
  path: '/internal/delegate/stop',
  body: DelegateStopBody,
  result: z.object({ ok: z.boolean(), stopped: z.unknown() }),
});
