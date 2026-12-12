import { TurnFailedError } from '../../src/providers/claude/limits.js';

/**
 * A failure the provider states as permanent: it fails the turn at once. Any other failure that nothing names is
 * tried three times first (src/retryPolicy.ts), which a test of what a failed turn looks like does not want.
 */
export const refused = (message: string): TurnFailedError =>
  new TurnFailedError(message, undefined, false, true);
