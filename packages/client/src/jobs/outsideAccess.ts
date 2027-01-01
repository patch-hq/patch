import type { OutsideAccess } from '@patch/wire/jobs';

/** The two standings a job or subscription has on outside content: ask each time, or follow Agent access. */
export const OUTSIDE_ACCESS_WORDS = { ask: 'Always ask', settings: 'Use my settings' } as const;

/** How a job or subscription's standing on outside content is named. */
export function outsideAccessLabel(access: OutsideAccess | undefined): string {
  return access === undefined ? OUTSIDE_ACCESS_WORDS.ask : OUTSIDE_ACCESS_WORDS.settings;
}
