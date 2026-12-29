// The deliveries an address remembers (spec/08 § Replay): what names one, how
// long it is held, and that the memory stays bounded however many arrive.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webhookPreset, replayOf, type WebhookCheck } from '@patch/wire/jobs';
import { verifyCheck } from '../src/jobs/webhook/check.js';
import { DELIVERY_MEMORY_CAP, DeliveryMemory, deliveryOf } from '../src/jobs/webhook/deliveries.js';
import type { WebhookRequest } from '../src/jobs/webhook/source.js';

const request = (headers: Record<string, string>, raw = '{"a":1}'): WebhookRequest => ({
  method: 'POST',
  url: 'https://patch.test/api/webhooks/a_1',
  headers,
  query: {},
  body: JSON.parse(raw),
  raw: Buffer.from(raw),
});

describe('what names a delivery', () => {
  const slack = webhookPreset('slack')!.check;
  const signedId: WebhookCheck = {
    type: 'signature',
    header: 'x-sig',
    hash: 'sha256',
    encoding: 'hex',
    content: '{id}.{timestamp}.{body}',
    timestamp: { source: { in: 'header', name: 'x-ts' }, unit: 'milliseconds' },
    id: { in: 'header', name: 'x-id' },
    tolerance: 60,
  };

  it('is the signed timestamp and body, held until the check would call it stale', () => {
    const a = deliveryOf(slack, request({ 'x-slack-request-timestamp': '1000' }));
    expect(a?.until).toBe(1000 * 1000 + 300_000);
    expect(deliveryOf(slack, request({ 'x-slack-request-timestamp': '1000' }))).toEqual(a);
    expect(deliveryOf(slack, request({ 'x-slack-request-timestamp': '1001' }))?.key).not.toBe(
      a?.key,
    );
    expect(
      deliveryOf(slack, request({ 'x-slack-request-timestamp': '1000' }, '{"a":2}'))?.key,
    ).not.toBe(a?.key);
  });

  it('is the sender’s id when the signature covers it, so its retry is the same delivery', () => {
    const first = deliveryOf(signedId, request({ 'x-ts': '5000', 'x-id': 'evt_1' }));
    const retry = deliveryOf(signedId, request({ 'x-ts': '9000', 'x-id': 'evt_1' }, '{"a":2}'));
    expect(first?.until).toBe(5000 + 60_000);
    expect(retry?.key).toBe(first?.key);
    expect(deliveryOf(signedId, request({ 'x-ts': '5000', 'x-id': 'evt_2' }))?.key).not.toBe(
      first?.key,
    );
  });

  it('ignores an id the signature does not cover: a copy could change it', () => {
    const unsignedId: WebhookCheck = { ...signedId, content: '{timestamp}.{body}' };
    const a = deliveryOf(unsignedId, request({ 'x-ts': '5000', 'x-id': 'evt_1' }));
    expect(deliveryOf(unsignedId, request({ 'x-ts': '5000', 'x-id': 'other' }))?.key).toBe(a?.key);
  });

  it.each(['slack', 'stripe'])(
    'is the same for a captured %s request sent again with another query, host or method',
    (preset) => {
      const check = webhookPreset(preset)!.check;
      const raw = '{"a":1}';
      const mac = (text: string) => createHmac('sha256', 'k').update(text).digest('hex');
      const captured = request(
        preset === 'slack'
          ? {
              'x-slack-request-timestamp': '1000',
              'x-slack-signature': `v0=${mac(`v0:1000:${raw}`)}`,
            }
          : { 'stripe-signature': `t=1000,v1=${mac(`1000.${raw}`)}` },
        raw,
      );
      const key = deliveryOf(check, captured)?.key;
      expect(key).toBeDefined();
      const copies: WebhookRequest[] = [
        { ...captured, url: `${captured.url}?x=1`, query: { x: '1' } },
        { ...captured, url: 'https://other.test/api/webhooks/a_1' },
        { ...captured, method: 'PUT' },
      ];
      for (const copy of copies) {
        // The sender's signature still holds, so only the memory can turn the copy away.
        expect(verifyCheck(check, 'k', copy, 1_000_000)).toEqual({ ok: true });
        expect(deliveryOf(check, copy)?.key).toBe(key);
      }
    },
  );

  it('includes the URL or the method only when the signature covers it', () => {
    const base = request({ 'x-ts': '5000', 'x-id': 'e' });
    const otherUrl = { ...base, url: `${base.url}?x=1` };
    const otherMethod = { ...base, method: 'PUT' };
    const same = (content: string, other: WebhookRequest) => {
      const check: WebhookCheck = { ...signedId, content };
      return deliveryOf(check, other)?.key === deliveryOf(check, base)?.key;
    };
    expect(same('{url}.{timestamp}.{body}', otherUrl)).toBe(false);
    expect(same('{url}.{timestamp}.{body}', otherMethod)).toBe(true);
    expect(same('{method}.{timestamp}.{body}', otherMethod)).toBe(false);
    expect(same('{method}.{timestamp}.{body}', otherUrl)).toBe(true);
  });

  it('is nothing for a check that cannot tell a copy from a new request, and the address says so', () => {
    const { tolerance: _t, ...noAge } = signedId;
    const cases: WebhookCheck[] = [
      { type: 'none' },
      { type: 'token', from: { in: 'header', name: 'x-k' } },
      webhookPreset('github')!.check,
      noAge as WebhookCheck,
      { ...signedId, content: '{body}' },
    ];
    for (const check of cases) {
      expect(replayOf(check)).toBe('undetectable');
      expect(deliveryOf(check, request({ 'x-ts': '5000', 'x-id': 'e' }))).toBeUndefined();
    }
    expect(replayOf(slack)).toBe('remembered');
    expect(replayOf(signedId)).toBe('remembered');
  });
});

describe('an address’s memory of deliveries', () => {
  let dir: string;
  let now: number;
  const logger = { error: vi.fn() };
  const memory = () => new DeliveryMemory(dir, logger, () => now);
  const file = () => join(dir, 'webhook-deliveries', 'a_1.jsonl');
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-deliveries-'));
    now = 1_000;
    logger.error.mockClear();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes a delivery once while it is held, and again after it has run out', () => {
    const m = memory();
    expect(m.remember('a_1', { key: 'k', until: 2_000 })).toBe('new');
    expect(m.remember('a_1', { key: 'k', until: 2_000 })).toBe('duplicate');
    expect(m.remember('a_2', { key: 'k', until: 2_000 })).toBe('new');
    now = 2_000; // the last moment the check still takes it
    expect(m.remember('a_1', { key: 'k', until: 2_000 })).toBe('duplicate');
    now = 2_001;
    expect(m.remember('a_1', { key: 'k', until: 3_000 })).toBe('new');
  });

  it('still knows a delivery after a restart', () => {
    memory().remember('a_1', { key: 'k', until: 2_000 });
    expect(memory().remember('a_1', { key: 'k', until: 2_000 })).toBe('duplicate');
  });

  it('skips a line a crash cut short, loudly, and keeps the rest', () => {
    memory().remember('a_1', { key: 'k', until: 2_000 });
    appendFileSync(file(), '["torn",');
    const m = memory();
    expect(m.remember('a_1', { key: 'k', until: 2_000 })).toBe('duplicate');
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('refuses a delivery past its cap, and takes one again when room runs out of the old', () => {
    const m = memory();
    for (let i = 0; i < DELIVERY_MEMORY_CAP; i++) {
      expect(m.remember('a_1', { key: `k${i}`, until: 2_000 })).toBe('new');
    }
    expect(m.remember('a_1', { key: 'one-more', until: 2_000 })).toBe('full');
    now = 2_001;
    expect(m.remember('a_1', { key: 'one-more', until: 3_000 })).toBe('new');
  });

  it('stays bounded over 100,000 deliveries: the file is rewritten without those that ran out', () => {
    const m = memory();
    for (let i = 0; i < 100_000; i++) {
      now += 10;
      expect(m.remember('a_1', { key: `k${i}`, until: now + 1_000 })).toBe('new');
    }
    // 100 are live at once; the file never holds more than twice that and a little.
    const lines = readFileSync(file(), 'utf8').trim().split('\n');
    expect(lines.length).toBeLessThanOrEqual(2 * 100 + 64);
    expect(memory().remember('a_1', { key: 'k99999', until: now + 1_000 })).toBe('duplicate');
    expect(memory().remember('a_1', { key: 'k10', until: now + 1_000 })).toBe('new');
  });

  it('forgets everything an address held when the address goes', () => {
    const m = memory();
    m.remember('a_1', { key: 'k', until: 2_000 });
    m.forget('a_1');
    expect(existsSync(file())).toBe(false);
    expect(m.remember('a_1', { key: 'k', until: 2_000 })).toBe('new');
    m.forget('never-seen');
  });
});
