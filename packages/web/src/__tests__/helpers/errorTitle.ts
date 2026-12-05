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
