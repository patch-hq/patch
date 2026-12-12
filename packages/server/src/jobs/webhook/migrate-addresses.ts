// A job stored before addresses existed carries its check, secret and sender
// inline. This gives it an address and rewrites its trigger to name it, so the
// URL it already had keeps working: the address takes the URL's last part as
// its id. Safe to run again: a job already on an address is left alone.
//
//  - Jobs on the shared URL (`shared`, or the old `todoist` scheme) listen on
//    one address together, with the sender's id as its id (`todoist` keeps
//    `/api/webhooks/todoist`; with no sender it is `shared`). The first job's
//    settings are the address's. A job whose settings differ cannot share it,
//    so it gets its own address under its own id rather than a request it was
//    never checked against.
//  - Every other webhook job gets its own address, under the job's id, which
//    is the URL it already has.

import { webhookPreset, type WebhookCheck, type WebhookHandshake } from '@patch/wire/jobs';
import type { Logger } from 'pino';
import { ADDRESS_ID_REGEX, type AddressStore } from './addresses.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const sameSettings = (
  a: { check: WebhookCheck; secret?: string | undefined; handshake?: WebhookHandshake | undefined },
  b: { check: unknown; secret?: unknown; handshake?: unknown },
): boolean =>
  JSON.stringify([a.check, a.secret ?? null, a.handshake ?? null]) ===
  JSON.stringify([b.check, b.secret ?? null, b.handshake ?? null]);

/** True when the job still carries its webhook settings inline and has no address yet. */
export function needsAddress(raw: unknown): boolean {
  if (!isObj(raw) || !isObj(raw['trigger'])) return false;
  const t = raw['trigger'];
  return t['type'] === 'webhook' && !('address' in t) && isObj(t['check']);
}

/** The job with its trigger on an address (created if need be), and whether anything changed. */
export function migrateToAddress(
  raw: unknown,
  addresses: AddressStore,
  logger: Logger,
): { job: unknown; changed: boolean } {
  if (!needsAddress(raw)) return { job: raw, changed: false };
  const r = raw as Obj;
  const t = r['trigger'] as Obj;
  const jobId = String(r['id']);
  const settings = {
    check: t['check'] as WebhookCheck,
    ...(typeof t['secret'] === 'string' ? { secret: t['secret'] } : {}),
    ...(isObj(t['handshake']) ? { handshake: t['handshake'] as WebhookHandshake } : {}),
  };
  const preset = typeof t['preset'] === 'string' ? t['preset'] : undefined;
  const sharedId = preset !== undefined && ADDRESS_ID_REGEX.test(preset) ? preset : 'shared';
  let id = t['shared'] === true ? sharedId : jobId;
  let name =
    t['shared'] === true
      ? (webhookPreset(preset)?.label ?? 'Shared')
      : typeof r['name'] === 'string'
        ? (r['name'] as string)
        : jobId;
  const existing = addresses.get(id);
  if (existing && id !== jobId && !sameSettings(settings, existing)) {
    logger.warn(
      { jobId, address: id },
      'webhook job on a shared address with different settings: given its own address',
    );
    id = jobId;
    name = typeof r['name'] === 'string' ? (r['name'] as string) : jobId;
  }
  if (!addresses.get(id)) {
    addresses.create({ id, name, ...(preset !== undefined ? { preset } : {}), ...settings });
  }
  return {
    job: {
      ...r,
      trigger: {
        type: 'webhook',
        address: id,
        ...(typeof t['path'] === 'string' ? { path: t['path'] } : {}),
      },
    },
    changed: true,
  };
}
