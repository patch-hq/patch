import { z } from 'zod';
import { route } from './route.js';

/** The body is the calling chat's edit of its meeting's notes, checked by the handler against the wire's edit schema. */
export const meetingNotes = route({
  method: 'POST',
  path: '/internal/meeting-notes',
  result: z.object({ ok: z.boolean(), changed: z.string() }),
});
