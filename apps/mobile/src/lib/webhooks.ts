// What the Webhooks screens decide before they draw (spec/08 § Addresses, § Request log): the
// words on a row, the group chips, how a request shows in the log. Pure data in, words out.

import { webhookPreset, type WebhookAddressView, type WebhookGroupView } from '@patch/wire/jobs';

/** The groups a webhook is in, as the row's second line says them: "Personal messages, All messages". */
export function groupNames(
  a: Pick<WebhookAddressView, 'groups'>,
  groups: readonly Pick<WebhookGroupView, 'id' | 'name'>[],
): string {
  const names = new Map(groups.map((g) => [g.id, g.name]));
  return (a.groups ?? []).flatMap((id) => names.get(id) ?? []).join(', ');
}

/** The webhooks a group chip narrows the list to; no chip is every webhook. */
export function inGroup<T extends Pick<WebhookAddressView, 'groups'>>(
  addresses: readonly T[],
  group: string | null,
): T[] {
  return group === null
    ? [...addresses]
    : addresses.filter((a) => (a.groups ?? []).includes(group));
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

/** The sender a webhook is checked as: its preset's name, else what its check amounts to. */
export function senderName(a: Pick<WebhookAddressView, 'preset' | 'check'>): string {
  const preset = webhookPreset(a.preset);
  if (preset) return preset.label;
  if (a.check.type === 'none') return 'None';
  const c = a.check;
  const bearer =
    c.type === 'token' &&
    c.from.in === 'header' &&
    c.from.name.toLowerCase() === 'authorization' &&
    c.prefix === 'Bearer ';
  return bearer ? 'Bearer token' : 'Other';
}

/** The time a request arrived: the clock today, the date and clock before. */
export function whenLabel(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (new Date(now).toDateString() === d.toDateString()) return clock;
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${day} ${clock}`;
}

/** How long a rotated-out secret keeps working, in the words of the Rotate choice. */
export const KEEP_WORDS = [
  ['none', 'No time'],
  ['1h', '1 hour'],
  ['24h', '24 hours'],
  ['7d', '7 days'],
] as const;

/** "1,234" */
export const count = (n: number): string => n.toLocaleString('en-GB');

/** The one line a Subscribed row shows: "Personal messages webhooks". */
export function targetWords(name: string, kind: 'webhook' | 'group'): string {
  return kind === 'group' ? `${name} webhooks` : `${name} webhook`;
}
