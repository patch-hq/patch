/** The sentence a host error gives, for a dialog to show. */
export function pathErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
