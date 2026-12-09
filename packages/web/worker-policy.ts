// A worker runs under the policy sent with its own script, and hashed assets are
// cached as immutable, headers and all. So a worker's file is named for the
// policy too: a policy change gives every worker a new URL rather than leaving
// cached copies under the old one.
import { createHash } from 'node:crypto';
import { APP_CSP, cspHeader } from '@patch/wire/app-csp';

export function workerFileNames(policy = cspHeader(APP_CSP)): string {
  const tag = createHash('sha256').update(policy).digest('hex').slice(0, 8);
  return `assets/[name]-[hash]-${tag}.js`;
}
