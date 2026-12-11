import { z } from 'zod';
import { ScreensRequestEvent } from '../events.js';
import { BACKEND_IDS } from '../providers.js';
import { route } from './route.js';

const ScreenRequestBody = ScreensRequestEvent.omit({ type: true, requestId: true });

export const toolPrompts = route({
  method: 'GET',
  path: '/internal/tool-prompts',
  result: z.record(z.string()),
});

export const accounts = route({ method: 'GET', path: '/internal/accounts', result: z.unknown() });

export const screens = route({
  method: 'POST',
  path: '/internal/screens',
  body: ScreenRequestBody,
  result: z.object({ message: z.string() }),
});

const AccountsParams = z.object({ backendId: z.enum(BACKEND_IDS) }).strict();

/** The shared accounts as the server holds them, relayed over the host's link. */
export const accountsList = route({ method: 'GET', path: '/accounts', result: z.unknown() });

export const accountsOrder = route({
  method: 'PUT',
  path: '/accounts/:backendId/order',
  params: AccountsParams,
  body: z.object({ accountIds: z.array(z.string().min(1)).min(1) }).strict(),
  result: z.unknown(),
});

export const accountsStrategy = route({
  method: 'PUT',
  path: '/accounts/:backendId/strategy',
  params: AccountsParams,
  body: z
    .object({ strategy: z.enum(['priority', 'round-robin', 'soonest-reset', 'least-used']) })
    .strict(),
  result: z.unknown(),
});
