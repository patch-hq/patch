// What the Webhooks pages decide before they draw: the sender a webhook is checked as, the line
// a request shows, and where a set of ticked webhooks stands against each group. Pure data in,
// words out; the pages only draw it.

import {
  WEBHOOK_PRESETS,
  webhookPreset,
  type WebhookAddressPatch,
  type WebhookAddressView,
  type WebhookCheck,
  type WebhookGroupView,
} from '@patch/wire/jobs';

/** The check a "Bearer token" sender means: the secret in `Authorization: Bearer <secret>`. */
export const BEARER_CHECK: WebhookCheck = {
  type: 'token',
  from: { in: 'header', name: 'authorization' },
  prefix: 'Bearer ',
};
/** The check "Other" means: the secret as it is, in an `X-Webhook-Secret` header. */
export const OTHER_CHECK: WebhookCheck = {
  type: 'token',
  from: { in: 'header', name: 'x-webhook-secret' },
};

export const SENDER_BEARER = 'bearer';
export const SENDER_NONE = 'none';
export const SENDER_OTHER = 'other';

export interface SenderOption {
  value: string;
  label: string;
}

/** The Sender dropdown: Bearer token, then the presets by name, then None and Other. */
export function senderOptions(): SenderOption[] {
  const presets = [...WEBHOOK_PRESETS]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((p) => ({ value: p.id, label: p.label }));
  return [
    { value: SENDER_BEARER, label: 'Bearer token' },
    ...presets,
    { value: SENDER_NONE, label: 'None' },
    { value: SENDER_OTHER, label: 'Other' },
  ];
}

const isBearer = (c: WebhookCheck): boolean =>
  c.type === 'token' &&
  c.from.in === 'header' &&
  c.from.name.toLowerCase() === 'authorization' &&
  c.prefix === 'Bearer ';

/** Which Sender option an address is: its preset, else what its check amounts to. */
export function senderOf(a: Pick<WebhookAddressView, 'preset' | 'check'>): string {
  if (webhookPreset(a.preset)) return a.preset as string;
  if (a.check.type === 'none') return SENDER_NONE;
  return isBearer(a.check) ? SENDER_BEARER : SENDER_OTHER;
}

export function senderLabel(a: Pick<WebhookAddressView, 'preset' | 'check'>): string {
  const value = senderOf(a);
  return senderOptions().find((o) => o.value === value)?.label ?? 'Other';
}

/** What choosing a sender writes on the address: its check, preset and handshake. */
export function senderPatch(value: string): WebhookAddressPatch {
  if (value === SENDER_BEARER) return { check: BEARER_CHECK, preset: null, handshake: null };
  if (value === SENDER_NONE) return { check: { type: 'none' }, preset: null, handshake: null };
  if (value === SENDER_OTHER) return { check: OTHER_CHECK, preset: null, handshake: null };
  const preset = webhookPreset(value);
  if (!preset) throw new Error(`unknown sender "${value}"`);
  return { check: preset.check, preset: preset.id, handshake: preset.handshake ?? null };
}

/** What choosing a sender sends to make a new address. */
export function senderCreate(
  name: string,
  value: string,
): { name: string; preset?: string; bearer?: true; check?: WebhookCheck } {
  if (value === SENDER_BEARER) return { name, bearer: true };
  if (value === SENDER_NONE) return { name, check: { type: 'none' } };
  if (value === SENDER_OTHER) return { name, check: OTHER_CHECK };
  return { name, preset: value };
}

/** A new secret for an address a sender change has just made need one; the sender picks it where it can. */
export function needsSecret(value: string, a: Pick<WebhookAddressView, 'secret'>): boolean {
  if (value === SENDER_NONE || a.secret !== undefined) return false;
  const preset = webhookPreset(value);
  return preset === undefined || preset.secret === 'choose';
}

/** The request body on one line, as the log shows it. */
export function oneLine(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

/** The body as pretty JSON when it is JSON, else as it came. */
export function prettyBody(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export function startOfToday(now: number = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export type TickState = 'on' | 'some' | 'off';

/** Where the ticked webhooks stand against one group: all in it, some, or none. */
export function groupState(
  group: Pick<WebhookGroupView, 'addresses'>,
  ticked: readonly string[],
): TickState {
  if (ticked.length === 0) return 'off';
  const inside = ticked.filter((id) => group.addresses.includes(id)).length;
  return inside === ticked.length ? 'on' : inside === 0 ? 'off' : 'some';
}

/** A group's own words: "Personal messages webhooks", or "Phone webhook". */
export function targetWords(name: string, kind: 'webhook' | 'group'): string {
  return kind === 'group' ? `${name} webhooks` : `${name} webhook`;
}

export const addressUrl = (origin: string, id: string): string => `${origin}/api/webhooks/${id}`;

/** "1,234" */
export const count = (n: number): string => n.toLocaleString('en-GB');

/** Webhooks made this session, so the page they open on shows the secret once, where it can be copied. */
export const justCreated = new Set<string>();

/** How long a rotated-out secret keeps working, in the words of the Rotate panel. */
export const KEEP_WORDS = [
  ['none', 'No time'],
  ['1h', '1 hour'],
  ['24h', '24 hours'],
  ['7d', '7 days'],
] as const;
