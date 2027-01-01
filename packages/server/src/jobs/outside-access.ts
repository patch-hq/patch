// Who may give outside content full access, and what a host is told about it (spec/08 § Outside content).

import type { OutsideContentMode, WireEvent } from '@patch/wire';
import type { ChangedBy, WebhookAddressView, WebhookLast } from '@patch/wire/jobs';
import { isPerson, type AuthedCaller } from '../caller/caller.js';
import { withoutSecrets } from './webhook/redact.js';

/** The first protocol on which a host restricts a run. An older one would run it unrestricted. */
export const RESTRICTING_PROTOCOL = 21;
/** The job or subscription an event runs for. */
export const jobOfEvent = (event: WireEvent): string | undefined =>
  (event.type === 'chat.input' || event.type === 'chat.spawn_request') &&
  event.source?.kind === 'job'
    ? event.source.jobId
    : undefined;

/**
 * Whether work from this job or subscription, or from none, always asks. Only the account's own setting lets a
 * stored mark go: a job's grant is a person's yes to the job, and a restricted turn may have written what it runs.
 */
export const alwaysAsksFor =
  (
    mode: () => OutsideContentMode,
    jobs: { get(id: string): { outsideAccess?: unknown } | null | undefined },
    subscriptions: { get(id: string): { outsideAccess?: unknown } | null | undefined },
  ) =>
  (jobId: string | undefined, marked: boolean): boolean =>
    mode() !== 'settings' &&
    (marked ||
      jobId === undefined ||
      (subscriptions.get(jobId) ?? jobs.get(jobId))?.outsideAccess === undefined);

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

/** The same event without the marks it was stored with: the account lets such work follow its settings. */
export function withoutRestriction(event: WireEvent): WireEvent {
  if (event.type === 'patch.send_to') return { ...event, restricted: undefined };
  if (event.type !== 'chat.input' && event.type !== 'chat.spawn_request') return event;
  const source =
    event.source?.kind === 'job' ? { ...event.source, restricted: undefined } : event.source;
  return event.type === 'chat.input'
    ? { ...event, source, restricted: undefined }
    : { ...event, source };
}

/** Whether the host must restrict this, and so must be new enough to. */
export function needsRestrictingHost(event: WireEvent): boolean {
  const source = markedSource(event);
  return source !== undefined && source.access === undefined;
}

/** Whether the turn this starts, as it is sent, is one outside content started. */
export const startsRestricted = (event: WireEvent): boolean =>
  carriesRestriction(event) || needsRestrictingHost(event);

/** A caller as the one changing a job or a webhook. An agent's call counts as asked once its card was allowed. */
export const changedBy = (auth: AuthedCaller): ChangedBy => ({
  person: isPerson(auth),
  asked: auth.kind === 'allowed-agent',
});

/** A call a host passes on for a chat, which it asked about first where that was needed. */
export const askedByHost: ChangedBy = { person: false, asked: true };

/** A webhook as this caller may see it: its existing secrets are a person's only, since holding one sends as the sender. */
export function shownTo(address: WebhookAddressView, auth: AuthedCaller): WebhookAddressView {
  if (isPerson(auth)) return address;
  const { secret: _secret, previousSecret: _previous, ...rest } = address;
  return rest;
}

/** An address's last requests as this caller may see them. */
export function lastShownTo(
  last: WebhookLast,
  address: WebhookAddressView | null,
  auth: AuthedCaller,
): WebhookLast {
  if (isPerson(auth)) return last;
  return {
    ...(last.received ? { received: withoutSecrets(last.received, address) } : {}),
    ...(last.rejected ? { rejected: withoutSecrets(last.rejected, address) } : {}),
  };
}
