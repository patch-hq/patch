// Who may give outside content full access, and what a host is told about it (spec/08 § Outside content).

import type { WireEvent } from '@patch/wire';

/** The surfaces a person drives. A terminal's credential is the one a host borrows. */
export const PERSONS_APP: ReadonlySet<string> = new Set(['web', 'desktop', 'mobile', 'screen']);

/** The first protocol on which a host restricts a run. An older one would run it unrestricted. */
export const RESTRICTING_PROTOCOL = 21;
/** The first protocol on which a host reads `restricted` on what a chat sends or schedules. */
export const RESTRICTED_CARRY_PROTOCOL = 22;

/** Whether a restricted chat or turn sent or scheduled this. */
export function carriesRestriction(event: WireEvent): boolean {
  if (event.type === 'chat.input' && event.restricted) return true;
  if (event.type !== 'chat.input' && event.type !== 'chat.spawn_request') return false;
  return event.source?.kind === 'job' && event.source.restricted === true;
}

function markedSource(event: WireEvent) {
  if (event.type !== 'chat.input' && event.type !== 'chat.spawn_request') return undefined;
  return event.source?.kind === 'job' && event.source.mark !== undefined ? event.source : undefined;
}

/** A fire that carries outside content, with the grant as it stands now. Anything else is unchanged. */
export function withGrant<E extends WireEvent>(event: E, granted: boolean): E {
  const source = markedSource(event);
  if (source === undefined) return event;
  const { access: _was, ...rest } = source;
  return { ...event, source: granted ? { ...rest, access: 'full' as const } : rest };
}

/** Whether the host must restrict this, and so must be new enough to. */
export function needsRestrictingHost(event: WireEvent): boolean {
  const source = markedSource(event);
  return source !== undefined && source.access === undefined;
}
