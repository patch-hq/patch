import { describe, expect, it } from 'vitest';
import { webhookPreset } from '@patch/wire/jobs';
import { keyText, candidates } from '../editor/FieldPicker.js';
import { adviceText, outcomeText } from '../editor/lastRequestCopy.js';
import {
  checkedWords,
  presetOf,
  type AddressSettings,
  senderOf,
  userChoosesSecret,
  withCheckType,
  withSecret,
  withSender,
} from '../editor/webhookCheck.js';

const none: AddressSettings = { name: 'A', check: { type: 'none' } };

describe('choosing a sender', () => {
  it('sets the sender’s check and handshake and keeps the secret', () => {
    const t = withSender({ ...none, secret: 's' }, 'slack');
    expect(t).toEqual({
      name: 'A',
      check: webhookPreset('slack')!.check,
      handshake: webhookPreset('slack')!.handshake,
      preset: 'slack',
      secret: 's',
    });
    expect(senderOf(t)).toBe('slack');
  });

  it('moving to another sender drops the first one’s handshake; any service drops the sender', () => {
    const t = withSender(withSender(none, 'slack'), 'github');
    expect(t).not.toHaveProperty('handshake');
    expect(senderOf(withSender(t, ''))).toBe('');
  });

  it('offers Generate only where the user picks the secret', () => {
    expect(userChoosesSecret(withSender(none, 'github'))).toBe(true);
    expect(userChoosesSecret(withSender(none, 'telegram'))).toBe(true);
    expect(userChoosesSecret(none)).toBe(true);
    for (const id of ['stripe', 'todoist', 'slack', 'svix', 'notion', 'linear']) {
      expect(userChoosesSecret(withSender(none, id)), id).toBe(false);
    }
  });
});

describe('the kind of check', () => {
  it('a hand-picked kind leaves the sender, keeps the secret, and None drops it', () => {
    const t = withSender({ ...none, secret: 's' }, 'github');
    const token = withCheckType(t, 'token');
    expect(token).toMatchObject({ check: { type: 'token' }, secret: 's' });
    expect(presetOf(token)).toBeUndefined();
    expect(withCheckType(token, 'none')).not.toHaveProperty('secret');
  });

  it('an emptied secret is absent, not blank', () => {
    expect(withSecret({ ...none, secret: 's' }, '')).not.toHaveProperty('secret');
  });
});

describe('the field picker', () => {
  const last = {
    received: {
      at: 1,
      method: 'POST',
      headers: { 'x-event': 'push' },
      body: JSON.stringify({
        event_data: { id: '6X7r', project_id: 2203306141 },
        initiator: { id: 1 },
        nothing: null,
      }),
    },
  };

  it('lists body fields by path, then headers, and skips nulls', () => {
    expect(candidates(last).map((c) => c.key)).toEqual([
      '{{payload.event_data.id}}',
      '{{payload.event_data.project_id}}',
      '{{payload.initiator.id}}',
      '{{headers.x-event}}',
    ]);
    expect(candidates(undefined)).toEqual([]);
  });

  it('reads a plain key as its field and any other key as its text', () => {
    expect(keyText('{{payload.event_data.id}}')).toBe('event_data.id');
    expect(keyText('{{headers.x-event}}')).toBe('headers.x-event');
    expect(keyText('{{payload.a}}{{^payload.a}}{{payload.b}}{{/payload.a}}')).toBe(
      '{{payload.a}}{{^payload.a}}{{payload.b}}{{/payload.a}}',
    );
  });
});

describe('last request words', () => {
  const base = { at: 0, method: 'POST', headers: {}, body: '' };
  it('says what happened and what to do', () => {
    const check = webhookPreset('stripe')!.check;
    const bad = { ...base, rejected: { code: 'mismatch' as const, field: 'stripe-signature' } };
    expect(outcomeText(bad, check)).toBe("Rejected: the signature doesn't match");
    expect(adviceText(bad, check, 'Stripe')).toBe(
      'Check the secret is the one Stripe shows for this endpoint.',
    );
    const ok = { ...base, handled: 'fired' as const };
    expect(outcomeText(ok, check)).toBe('Received. The job ran');
    expect(adviceText(ok, check, 'Stripe')).toBe('');
  });
});

describe('the one-line summary of how an address is checked', () => {
  it('says what is checked in words', () => {
    expect(checkedWords({ type: 'none' })).toBe('not checked');
    expect(checkedWords(webhookPreset('todoist')!.check)).toBe('signature checked');
    expect(checkedWords(webhookPreset('github')!.check)).toBe('signature checked');
    expect(checkedWords(webhookPreset('telegram')!.check)).toBe('token checked');
  });
});
