// What a surface is shown of a host's entry: the record keeps the provider id and the branch, the surface does not.

import type { NativeRef, WireEvent } from '@patch/wire';
import { isTranscriptEvent } from './record-rows.js';

const isLogged = (event: WireEvent): boolean =>
  isTranscriptEvent(event) || event.type === 'chat.tool_run_summary';

/** The branch a logged entry says it is on, if it says. */
export function entryBranch(event: WireEvent): string | undefined {
  const { branchId } = event as { branchId?: unknown };
  return isLogged(event) && typeof branchId === 'string' ? branchId : undefined;
}

/**
 * The entry without its provider id and branch. An entry that had a provider id says so with `branchable`
 * (spec/04 § Forking), so a surface offers an edit or side thread only where the fork would succeed.
 */
export function forSurfaces<E extends WireEvent>(event: E): E {
  const { nativeRef, ...bare } = event as E & { nativeRef?: NativeRef };
  const { branchId: _branch, ...unbranched } = bare as typeof bare & { branchId?: unknown };
  void _branch;
  const shown = isLogged(event) ? unbranched : bare;
  return (nativeRef === undefined ? shown : { ...shown, branchable: true }) as E;
}
