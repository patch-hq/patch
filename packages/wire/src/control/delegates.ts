import { z } from 'zod';
import { route } from './route.js';

// The calling chat is the parent: a delegate is always created under, and reached by, the chat that asked.

const DelegateStartBody = z
  .object({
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
    id: z.string().min(1),
    message: z.string().min(1),
    wait: z.boolean().optional(),
  })
  .strict();

const DelegateStopBody = z.object({ id: z.string().min(1) }).strict();

const delegateAnswer = z.object({ id: z.string() }).passthrough();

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
  result: z.object({ delegates: z.array(z.unknown()) }),
});

export const delegateStop = route({
  method: 'POST',
  path: '/internal/delegate/stop',
  body: DelegateStopBody,
  result: z.object({ ok: z.boolean(), stopped: z.unknown() }),
});
