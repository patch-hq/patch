import { z } from 'zod';
import { route } from './route.js';

export const SpawnBody = z
  .object({
    folder: z.string().min(1),
    /** The host to create the chat on; omitted means this host. */
    host: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    /** Goal to arm on the new chat. */
    goal: z.string().min(1).optional(),
    callerChatId: z.string().min(1).optional(),
    /** The stored account the chat starts on: its id or its label. Refused if not held. */
    account: z.string().min(1).optional(),
    /** Spawn into Hidden. */
    hidden: z.boolean().optional(),
    model: z.string().min(1).optional(),
    permissionMode: z
      .enum(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])
      .optional(),
  })
  .strict();

export const spawn = route({
  method: 'POST',
  path: '/internal/spawn',
  body: SpawnBody,
  result: z.object({ chatId: z.string(), host: z.string() }),
});
