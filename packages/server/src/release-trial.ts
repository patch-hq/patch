// A release the installer has started but not yet put through its open check can
// still be rolled back, so no host may move to it (spec/11 § A release on trial).
// Only the installer's checked path writes trial-release.json: a server run any
// other way (desktop app, Docker, a checkout) is never on trial.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RELEASE_ON_TRIAL_MESSAGE =
  'The server is still checking its new release. Hosts update once it has passed; ' +
  'if this persists, run the server install again.';

/** Is `release`, installed at `home`, still waiting for its open check? */
export function releaseOnTrial(home: string | undefined, release: string | undefined): boolean {
  if (!home || !release) return false;
  const file = join(home, 'trial-release.json');
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  return (JSON.parse(raw) as { release?: unknown }).release === release;
}
