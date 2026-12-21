import { errorCopy } from '@patch/wire';

type FailedLabel = Parameters<typeof errorCopy.failed>[0];
import { useUiStore } from '../stores/uiStore.js';

/** Runs `fn`; a refusal is toasted as "Couldn't <label>" rather than swallowed. */
export function useRowAction(label: FailedLabel, fn: () => Promise<unknown>): () => void {
  const pushError = useUiStore((s) => s.pushError);
  return () => {
    fn().catch((err: unknown) => pushError(errorCopy.failed(label), { detail: err as Error }));
  };
}
