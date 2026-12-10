import type { JSX } from 'react';
import { JobsRoute } from '../../JobsRoute.js';

/** Shell for the jobs list tab. The list agent replaces the body and deletes JobsRoute. */
export function JobsListTab(): JSX.Element {
  return <JobsRoute />;
}
