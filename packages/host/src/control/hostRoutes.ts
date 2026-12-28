// The socket's routes that only this host's own CLI and checks call, so they are not in the shared contract.

import { z } from 'zod';
import { SpawnBody, route } from '@patch/wire/control';

const anything = z.unknown();
const chatId = z.object({ chatId: z.string().min(1) }).strict();
const id = z.object({ id: z.string().min(1) }).strict();

export const hostStop = route({ method: 'POST', path: '/stop', result: anything });

export const serverApiRelay = route({
  method: 'POST',
  path: '/server-api',
  body: z
    .object({
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z.string().min(1),
      body: z.unknown().optional(),
    })
    .strict(),
  result: anything,
});
export const serverEventsRelay = route({ method: 'GET', path: '/server-events', result: anything });

export const chatGet = route({ method: 'GET', path: '/chats/:id', params: id, result: anything });
export const chatsHere = route({ method: 'GET', path: '/list', result: anything });
export const chatStopHere = route({
  method: 'POST',
  path: '/stop-chat',
  body: chatId,
  result: z.object({ ok: z.boolean() }),
});
/** A spawn answered by this host itself rather than through the server. */
export const chatSpawnHere = route({
  method: 'POST',
  path: '/spawn-chat',
  body: SpawnBody,
  result: z.object({ chatId: z.string() }),
});
export const chatFiles = route({
  method: 'GET',
  path: '/internal/files/:chatId',
  params: chatId,
  query: z.object({ path: z.string().optional() }),
  result: anything,
});

export const diagLink = route({ method: 'GET', path: '/internal/diag/link', result: anything });
export const diagDropLink = route({
  method: 'POST',
  path: '/internal/diag/drop-link',
  result: z.object({ dropped: z.boolean() }),
});
export const diagFloodBuffer = route({
  method: 'POST',
  path: '/internal/diag/flood-buffer',
  body: chatId.extend({ count: z.number().int().positive().max(1_000_000) }).strict(),
  result: z.object({ bufferSize: z.number() }),
});
export const diagResume = route({
  method: 'GET',
  path: '/internal/diag/resume/:id',
  params: id,
  result: z.object({ resumeSessionId: z.string().nullable(), at: z.number() }),
});
