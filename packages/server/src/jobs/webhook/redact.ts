// What someone who is not a person may read of a kept request (spec/08 § Chat access). Applied as it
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

/**
 * `record` with no signature (one an older server kept says what a valid one would be) and no
 * secret of the address. A handshake that hands a secret over, taken or refused, keeps no body at all.
 */
export function withoutSecrets<R extends Kept>(record: R, address: Holder | null): R {
  const { signature: _signature, ...kept } = record;
  const secrets = [address?.secret, address?.previousSecret?.secret].flatMap((secret) =>
    // As it is, and as a JSON body writes it.
    secret ? [secret, JSON.stringify(secret).slice(1, -1)] : [],
  );
  const scrub = (text: string): string =>
    secrets.reduce((out, secret) => out.replaceAll(secret, MASK), text);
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
