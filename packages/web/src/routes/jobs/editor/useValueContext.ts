import { useMemo } from 'react';
import type { JobDraft, ValueContext } from '@patch/client';
import type { WebhookLast } from '@patch/wire/jobs';
import { useCheckTest } from './useCheckTest.js';

/** The values this job's prompt (and a "for each" key) can use, with the samples there are so far. */
export function useValueContext(
  draft: JobDraft,
  last: WebhookLast | undefined,
  zone: string,
): ValueContext {
  const { stdout } = useCheckTest(draft.base?.id ?? 'new', draft.gate);
  const { trigger, gate } = draft;
  return useMemo(
    () => ({
      trigger,
      gate,
      zone,
      ...(last ? { last } : {}),
      ...(stdout !== null ? { test: { stdout } } : {}),
    }),
    [trigger, gate, zone, last, stdout],
  );
}
