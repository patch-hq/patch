import { useUiStore } from '../../src/stores/uiStore';
import type { ErrorTitle } from '@patch/wire';

/**
 * A title for a test that needs an arbitrary one ('a', 'b', 'same message').
 * Product code cannot build one — only `errorCopy` makes titles — so the cast
 * lives here, in tests only.
 */
export function testTitle(text: string): ErrorTitle {
  return { text } as unknown as ErrorTitle;
}

/** What a person reads in a toast: its title, then the detail line when there is one. */
export function toastText(t: { message: string; detail?: string | null | undefined }): string {
  return t.detail ? `${t.message}: ${t.detail}` : t.message;
}

/** The newest failure toast as the {title, message} the old alert carried. */
export function lastFailure(): { title: string; message: string | undefined } | null {
  const e = useUiStore.getState().errors.at(-1);
  return e === undefined ? null : { title: e.message, message: e.detail ?? undefined };
}
