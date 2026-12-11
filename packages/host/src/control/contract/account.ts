import { z } from 'zod';
import { ScreensRequestEvent } from '@patch/wire';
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
