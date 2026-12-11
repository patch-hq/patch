import { ApiError } from '../../../api/rest.js';

// Pull the server's real reason out of a 400 body so a generic
// "invalid body" never hides which field failed (e.g. the action's
// skill|prompt rule). Falls back to the error message.
export function describeApiError(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as {
      error?: string;
      message?: string;
      issues?: Array<{ message?: string }>;
    } | null;
    const issue = body?.issues?.find((i) => i.message)?.message;
    if (issue) return body?.error ? `${body.error}: ${issue}` : issue;
    // `{ error, message }` — the server's own human-readable reason (e.g.
    // POST /api/jobs/recurrence/translate's `translation_failed`), preferred
    // over the bare host code so the toast says WHY, not just a slug.
    if (body?.message) return body.message;
    if (body?.error) return body.error;
  }
  return (e as Error).message;
}
