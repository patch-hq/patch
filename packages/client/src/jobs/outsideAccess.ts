import type { OutsideAccess } from '@patch/wire/jobs';

/** How a job or subscription's standing on outside content is named. */
export function outsideAccessLabel(access: OutsideAccess | undefined): string {
  if (access === undefined) return 'Restricted';
  return access === 'upgrade' ? 'Full access, kept at upgrade' : 'Full access';
}
