import { describe, expect, it } from 'vitest';
import { webhookPreset } from '@patch/wire/jobs';
import { keyText, candidates } from '../editor/FieldPicker.js';
import { adviceText, outcomeText } from '../editor/lastRequestCopy.js';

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
