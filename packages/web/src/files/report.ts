import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';

/** Run a background read for the Files UI; a failure is raised as an error, never left unhandled. */
export function report(work: Promise<unknown>): void {
  work.catch((err: unknown) => {
    useUiStore.getState().pushError(errorCopy.title('editorFailed'), { detail: err as Error });
  });
}
