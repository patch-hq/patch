// What someone who is not a person may read of a kept request (spec/08 § Agents and webhooks). Applied as it
// is read, so it covers records written before it.

import type { WebhookRejection } from '@patch/wire/jobs';
import type { WebhookAddressView } from '@patch/wire/jobs';
import { MASK } from './requests.js';

interface Kept {
  headers: Record<string, string>;
  body: string;
  signature?: unknown;
  rejected?: WebhookRejection | undefined;
  handled?: string | undefined;
  outcome?: string | undefined;
}

type Holder = Pick<WebhookAddressView, 'secret' | 'previousSecret' | 'handshake'>;

const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/** `text` with no secret of these webhooks: as it is, as JSON writes it, and as JSON holding a quote of it does. */
export function hideSecrets(text: string, of: readonly Holder[]): string {
  return of
    .flatMap((a) => [a.secret, a.previousSecret?.secret])
    .flatMap((secret) => (secret ? [secret, inJson(secret), inJson(inJson(secret))] : []))
    .reduce((out, secret) => out.replaceAll(secret, MASK), text);
}

/**
 * `record` with no signature and no secret of the address. A handshake that hands a secret over,
 * taken or refused, keeps no body at all.
 */
export function withoutSecrets<R extends Kept>(record: R, address: Holder | null): R {
  const { signature: _signature, ...kept } = record;
  const scrub = (text: string): string => hideSecrets(text, address ? [address] : []);
  const handedOver =
    record.rejected?.code === 'handshake-closed' ||
    (address?.handshake?.type === 'saveSecret' &&
      (record.handled === 'handshake' || record.outcome === 'handshake'));
  return {
    ...(kept as R),
    headers: Object.fromEntries(Object.entries(record.headers).map(([k, v]) => [k, scrub(v)])),
    body: handedOver ? MASK : scrub(record.body),
  };
}
