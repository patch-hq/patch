// What is taken out of a webhook request before anyone but its check has it: the proof before its
// jobs and chats do, and every secret of the address before it is kept (spec/08 § Request log).

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { WebhookAddressView, WebhookRejection } from '@patch/wire/jobs';
import type { JobLogs } from '../logs.js';
import type { AddressBook } from './addresses.js';
import { proofHeaders } from './check.js';
import { MASK, type RequestLog } from './requests.js';
import type { WebhookRequest } from './source.js';

type Mask = (text: string) => string;

/** A secret as the common JSON, URL and form encoders write it. */
function written(secret: string): string[] {
  const json = JSON.stringify(secret).slice(1, -1);
  const ascii = json.replace(
    /[\u0080-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  const form = new URLSearchParams([['', secret]]).toString().slice(1);
  const escaped = [json, ascii].flatMap((s) => [s, s.replaceAll('/', '\\/')]);
  return [secret, ...escaped, form, form.replaceAll('+', '%20')];
}

/** Masks these secrets in a text, however a request writes them. */
export function masker(secrets: (string | undefined)[]): Mask {
  const forms = [...new Set(secrets.flatMap((s) => (s ? written(s) : [])))];
  // Longest first, so one that starts with another is masked whole.
  forms.sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((out, form) => out.replaceAll(form, MASK), text);
}

const mapValues = (o: Record<string, string>, mask: Mask): Record<string, string> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, mask(v)]));

function maskedBody(value: unknown, mask: Mask): unknown {
  if (typeof value === 'string') return mask(value);
  if (typeof value === 'number') return mask(String(value)) === MASK ? MASK : value;
  if (Array.isArray(value)) return value.map((v) => maskedBody(v, mask));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskedBody(v, mask)]));
}

/** The request as it is kept: `mask` applied to its headers and its bytes. */
export function maskedRequest(req: WebhookRequest, mask: Mask): WebhookRequest {
  const text = req.raw.toString('utf8');
  const kept = mask(text);
  return {
    ...req,
    headers: mapValues(req.headers, mask),
    raw: kept === text ? req.raw : Buffer.from(kept),
  };
}

/**
 * The request as its jobs and chats are given it. The headers that can hold a proof are masked, and
 * so, wherever it is, is the secret of a check whose sender sends it. A signing sender never does,
 * so the words of its requests are left alone.
 */
export function withoutProof(
  {
    check,
    secret,
    previousSecret,
  }: Pick<WebhookAddressView, 'check' | 'secret' | 'previousSecret'>,
  req: WebhookRequest,
): WebhookRequest {
  const mask = masker(check.type === 'token' ? [secret, previousSecret?.secret] : []);
  const shown = maskedRequest(req, mask);
  for (const name of proofHeaders(check)) if (name in shown.headers) shown.headers[name] = MASK;
  return check.type === 'token' ? { ...shown, body: maskedBody(req.body, mask) } : shown;
}

interface Kept {
  headers: Record<string, string>;
  body: string;
  signature?: { received: string; signedText: string } | undefined;
  rejected?: WebhookRejection | undefined;
  handled?: string | undefined;
  outcome?: string | undefined;
}

type Holder = Pick<WebhookAddressView, 'secret' | 'previousSecret' | 'handshake'>;

const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/** `text` with no secret of these webhooks, however it is written, in JSON that quotes it included. */
export function hideSecrets(text: string, of: readonly Holder[]): string {
  const secrets = of.flatMap((a) => [a.secret, a.previousSecret?.secret]);
  return masker(secrets.flatMap((s) => (s ? [s, inJson(s)] : [])))(text);
}

/**
 * `record` with no secret of the address. A handshake that hands a secret over, taken or refused,
 * keeps no body at all.
 */
function maskedRecord<R extends Kept>(record: R, address: Holder | null): R {
  const mask = masker([address?.secret, address?.previousSecret?.secret]);
  const handedOver =
    record.rejected?.code === 'handshake-closed' ||
    (address?.handshake?.type === 'saveSecret' &&
      (record.handled === 'handshake' || record.outcome === 'handshake'));
  return {
    ...record,
    headers: mapValues(record.headers, mask),
    body: handedOver ? MASK : mask(record.body),
    ...(record.signature
      ? { signature: { ...record.signature, signedText: mask(record.signature.signedText) } }
      : {}),
  };
}

/**
 * What someone who is not a person may read of a kept request (spec/08 § Agents and webhooks): no
 * signature either. Applied as it is read, so a secret set since it was written is masked too.
 */
export function withoutSecrets<R extends Kept>(record: R, address: Holder | null): R {
  const { signature: _signature, ...kept } = maskedRecord(record, address);
  return kept as R;
}

/**
 * Once: records an older server kept are written again as this one keeps them. It left a secret in
 * the clear outside its own header, and beside each rejected signature the valid one, which reading
 * a record drops. An address that fails is said so, and all are done again at the next start.
 */
export function maskOldRecords(
  dir: string,
  jobs: Pick<AddressBook, 'listAddresses' | 'secretProblem'>,
  logs: Pick<JobLogs, 'readLast' | 'writeLast'>,
  requests: Pick<RequestLog, 'rewrite'>,
  logger: Pick<Logger, 'error'>,
): void {
  const marker = join(dir, 'webhook-records-masked');
  if (existsSync(marker)) return;
  let done = true;
  for (const address of jobs.listAddresses()) {
    try {
      const last = logs.readLast(address.id);
      for (const kind of ['received', 'rejected'] as const) {
        const entry = last[kind];
        if (entry) logs.writeLast(address.id, kind, maskedRecord(entry, address));
      }
      requests.rewrite(address.id, (r) => maskedRecord(r, address));
      const problem = jobs.secretProblem(address.id);
      if (problem !== undefined) throw new Error(problem);
    } catch (err) {
      done = false;
      logger.error({ addressId: address.id, err }, 'webhook: old records could not be masked');
    }
  }
  if (done) writeFileSync(marker, `${new Date().toISOString()}\n`, 'utf8');
}
