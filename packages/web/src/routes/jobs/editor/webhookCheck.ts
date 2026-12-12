// Editing a webhook's check and sender in the editor: what choosing a sender or
// a check type puts in the trigger. The facts about each sender live in the
// presets in @patch/wire; nothing about a sender is written here.

import {
  WEBHOOK_PRESETS,
  type WebhookAddressView,
  type WebhookCheck,
  type WebhookHandshake,
  type WebhookPreset,
} from '@patch/wire/jobs';

/**
 * The settings of an address as the editor holds them: those of a new address,
 * or an existing one being edited. `from` is the stored address it started from
 * (null for a new one), so a save sends only what changed.
 */
export interface AddressSettings {
  name: string;
  preset?: string;
  secret?: string;
  check: WebhookCheck;
  handshake?: WebhookHandshake;
}
export interface AddressDraft extends AddressSettings {
  from: WebhookAddressView | null;
}
type WebhookTrigger = AddressSettings;

export type CheckType = WebhookCheck['type'];
export type Signature = Extract<WebhookCheck, { type: 'signature' }>;
export type Token = Extract<WebhookCheck, { type: 'token' }>;

/** The sender picked: a preset id, or `''` for any service. */
export function blankAddress(): AddressDraft {
  return { name: '', check: { type: 'none' }, from: null };
}

/** An existing address opened for editing. */
export function editableAddress(a: WebhookAddressView): AddressDraft {
  return {
    name: a.name,
    ...(a.preset !== undefined ? { preset: a.preset } : {}),
    ...(a.secret !== undefined ? { secret: a.secret } : {}),
    check: a.check,
    ...(a.handshake !== undefined ? { handshake: a.handshake } : {}),
    from: a,
  };
}

/** How an address is checked, in the words of the one-line summary. */
export function checkedWords(check: WebhookCheck): string {
  return check.type === 'signature'
    ? 'signature checked'
    : check.type === 'token'
      ? 'token checked'
      : 'not checked';
}

export function senderOf(trigger: WebhookTrigger): string {
  return trigger.preset ?? '';
}

export function presetOf(trigger: WebhookTrigger): WebhookPreset | undefined {
  return WEBHOOK_PRESETS.find((p) => p.id === trigger.preset);
}

/** Choosing a sender sets its check and handshake, and keeps the secret typed so far. */
export function withSender<T extends WebhookTrigger>(trigger: T, id: string): T {
  const { preset: _p, handshake: _h, ...rest } = trigger;
  const next = WEBHOOK_PRESETS.find((p) => p.id === id);
  if (!next) return rest as T;
  return {
    ...rest,
    check: next.check,
    preset: next.id,
    ...(next.handshake ? { handshake: next.handshake } : {}),
  } as T;
}

export const DEFAULT_CHECKS: Record<CheckType, WebhookCheck> = {
  none: { type: 'none' },
  token: { type: 'token', from: { in: 'header', name: 'Authorization' }, prefix: 'Bearer ' },
  signature: { type: 'signature', header: 'X-Signature', hash: 'sha256', encoding: 'hex' },
};

export function withCheck<T extends WebhookTrigger>(trigger: T, check: WebhookCheck): T {
  return { ...trigger, check } as T;
}

/** Choosing the kind of check by hand leaves the sender as "any service". */
export function withCheckType<T extends WebhookTrigger>(trigger: T, type: CheckType): T {
  if (trigger.check.type === type) return trigger;
  const { preset: _p, handshake: _h, secret, ...rest } = trigger;
  const next = { ...rest, check: DEFAULT_CHECKS[type] };
  return (type === 'none' || secret === undefined ? next : { ...next, secret }) as T;
}

export function withSecret<T extends WebhookTrigger>(trigger: T, secret: string): T {
  const { secret: _s, ...rest } = trigger;
  return (secret === '' ? rest : { ...rest, secret }) as T;
}

export function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Does the sender or the user choose this secret? Only then is Generate offered. */
export function userChoosesSecret(trigger: WebhookTrigger): boolean {
  return presetOf(trigger)?.secret !== 'provided' && presetOf(trigger)?.secret !== 'handshake';
}
