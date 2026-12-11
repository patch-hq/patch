// Editing a webhook's check and sender in the editor: what choosing a sender or
// a check type puts in the trigger. The facts about each sender live in the
// presets in @patch/wire; nothing about a sender is written here.

import {
  WEBHOOK_PRESETS,
  type WebhookCheck,
  type WebhookPreset,
  type WebhookTrigger,
} from '@patch/wire/jobs';

export type CheckType = WebhookCheck['type'];
export type Signature = Extract<WebhookCheck, { type: 'signature' }>;
export type Token = Extract<WebhookCheck, { type: 'token' }>;

/** The sender picked: a preset id, or `''` for any service. */
export function senderOf(trigger: WebhookTrigger): string {
  return trigger.preset ?? '';
}

export function presetOf(trigger: WebhookTrigger): WebhookPreset | undefined {
  return WEBHOOK_PRESETS.find((p) => p.id === trigger.preset);
}

/** Choosing a sender sets its check and handshake, and keeps the secret typed so far. */
export function withSender(trigger: WebhookTrigger, id: string): WebhookTrigger {
  const { preset: _p, handshake: _h, ...rest } = trigger;
  const next = WEBHOOK_PRESETS.find((p) => p.id === id);
  if (!next) return rest;
  return {
    ...rest,
    check: next.check,
    preset: next.id,
    ...(next.handshake ? { handshake: next.handshake } : {}),
  };
}

export const DEFAULT_CHECKS: Record<CheckType, WebhookCheck> = {
  none: { type: 'none' },
  token: { type: 'token', from: { in: 'header', name: 'Authorization' }, prefix: 'Bearer ' },
  signature: { type: 'signature', header: 'X-Signature', hash: 'sha256', encoding: 'hex' },
};

export function withCheck(trigger: WebhookTrigger, check: WebhookCheck): WebhookTrigger {
  return { ...trigger, check };
}

/** Choosing the kind of check by hand leaves the sender as "any service". */
export function withCheckType(trigger: WebhookTrigger, type: CheckType): WebhookTrigger {
  if (trigger.check.type === type) return trigger;
  const { preset: _p, handshake: _h, secret, ...rest } = trigger;
  const next = { ...rest, check: DEFAULT_CHECKS[type] };
  return type === 'none' || secret === undefined ? next : { ...next, secret };
}

export function withSecret(trigger: WebhookTrigger, secret: string): WebhookTrigger {
  const { secret: _s, ...rest } = trigger;
  return secret === '' ? rest : { ...rest, secret };
}

export function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Does the sender or the user choose this secret? Only then is Generate offered. */
export function userChoosesSecret(trigger: WebhookTrigger): boolean {
  return presetOf(trigger)?.secret !== 'provided' && presetOf(trigger)?.secret !== 'handshake';
}
