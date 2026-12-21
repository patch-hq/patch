import { z } from 'zod';
import { route } from './route.js';

/** The body is the calling chat and the edit, checked by the handler against the wire's edit schema. */
export const meetingNotes = route({
  method: 'POST',
  path: '/internal/meeting-notes',
  result: z.object({ ok: z.boolean(), changed: z.string() }),
});
