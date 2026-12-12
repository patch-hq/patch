// The wire side of webhook groups, the request log and the Allow card
// (spec/08): what a trigger may name, what a query may ask, and that a client
// which does not know the new line still shows the message.

import { describe, it, expect } from 'vitest';
import { ChatMessageEvent } from '../src/index.js';
import {
  JobCreateBody,
  JobTrigger,
  WebhookAccess,
  WebhookAddress,
  WebhookRequestQuery,
  webhookTarget,
} from '../src/jobs.js';
import { describeLine } from '../src/rows/describeLine.js';

const ACTION = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' };

describe('a webhook trigger names an address or a group', () => {
  it('reads either from a stored job', () => {
    expect(JobTrigger.parse({ type: 'webhook', address: 'a_1' })).toEqual({
      type: 'webhook',
      address: 'a_1',
    });
    expect(JobTrigger.parse({ type: 'webhook', group: 'g_1' })).toEqual({
      type: 'webhook',
      group: 'g_1',
    });
    expect(webhookTarget({ address: 'a_1' })).toEqual({ kind: 'address', id: 'a_1' });
    expect(webhookTarget({ group: 'g_1' })).toEqual({ kind: 'group', id: 'g_1' });
    expect(webhookTarget({})).toBeNull();
    expect(webhookTarget({ address: 'a', group: 'g' })).toBeNull();
  });

  it('a body names exactly one; settings for a new address (the older form) still work', () => {
    const body = (trigger: unknown) =>
      JobCreateBody.safeParse({ name: 'x', trigger, action: ACTION });
    expect(body({ type: 'webhook', group: 'g_1' }).success).toBe(true);
    expect(body({ type: 'webhook', address: 'a_1' }).success).toBe(true);
    expect(body({ type: 'webhook', address: 'a_1', group: 'g_1' }).success).toBe(false);
    expect(body({ type: 'webhook' }).success).toBe(false);
    expect(body({ type: 'webhook', check: { type: 'none' } }).success).toBe(true);
  });

  it('an address carries its groups, standalone flag and previous secret; older files still read', () => {
    const base = { id: 'a', name: 'A', check: { type: 'none' }, createdAt: 1, updatedAt: 1 };
    expect(WebhookAddress.safeParse(base).success).toBe(true);
    const full = WebhookAddress.parse({
      ...base,
      standalone: true,
      groups: ['g_1'],
      previousSecret: { secret: 's', until: 5 },
    });
    expect(full.groups).toEqual(['g_1']);
  });
});

describe('request log query', () => {
  it('takes strings from a query string and refuses a page over 100', () => {
    expect(WebhookRequestQuery.parse({ limit: '50', last: '3', cursor: 'c' })).toEqual({
      limit: 50,
      last: 3,
      cursor: 'c',
    });
    expect(WebhookRequestQuery.safeParse({ limit: '101' }).success).toBe(false);
    expect(WebhookRequestQuery.safeParse({ last: '0' }).success).toBe(false);
    expect(WebhookRequestQuery.safeParse({ nope: 1 }).success).toBe(false);
  });
});

describe('chat access', () => {
  it('is Any chat or a list of chats', () => {
    expect(WebhookAccess.safeParse({ mode: 'any', chatIds: [] }).success).toBe(true);
    expect(WebhookAccess.safeParse({ mode: 'list', chatIds: ['c1'] }).success).toBe(true);
    expect(WebhookAccess.safeParse({ mode: 'some', chatIds: [] }).success).toBe(false);
  });
});

describe('the Allow card line', () => {
  const line = {
    type: 'webhook_subscription',
    jobId: 'j_1',
    name: 'Delivery updates',
    target: 'Royal Mail',
    targetKind: 'webhook',
  } as const;
  const message = (l: unknown) =>
    ChatMessageEvent.parse({
      type: 'chat.message',
      chatId: 'c1',
      role: 'system',
      content: 'This chat asks to subscribe to Royal Mail.',
      line: l,
      seq: 1,
    });

  it('is described, and survives the wire', () => {
    expect(message(line).line).toEqual(line);
    expect(describeLine(line, { clock: String, reset: String, approval: String })).toMatchObject({
      icon: 'eye',
      tone: 'warn',
      detail: 'Delivery updates',
    });
  });

  it('a client that does not know a line reads the message as plain text, not as an error', () => {
    // This is what an older client's parser does with the line above: it knows no such type.
    const parsed = message({ type: 'a_line_from_the_future', x: 1 });
    expect(parsed.line).toBeUndefined();
    expect(parsed.content).toBe('This chat asks to subscribe to Royal Mail.');
  });
});

describe('a delivery line and an older client', () => {
  const message = (line: unknown) =>
    ChatMessageEvent.parse({
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'Work on your own.\n\nDelivery updates',
      jobTrigger: true,
      line,
      seq: 1,
    });
  const delivery = {
    type: 'trigger',
    source: 'job',
    detail: 'Work on your own.',
    webhook: { sender: 'Phone', line: 'Delivery updates' },
    body: 'b',
  };

  it('survives the wire', () => {
    expect(message(delivery).line).toEqual(delivery);
  });

  it('is a line an older client cannot read, so it draws the job fire it always did', () => {
    // An older build's `trigger` line is strict and has no `webhook` key. Its message schema drops
    // a line it cannot read (as for an unknown line type above) and keeps `jobTrigger` and the text.
    const { webhook: _new, ...older } = delivery;
    expect(message(older).line).toEqual(older);
    expect(Object.keys(delivery)).toContain('webhook');
    const dropped = message({
      type: 'trigger',
      source: 'job',
      body: 'b',
      a_key_this_build_does_not_know: 1,
    });
    expect(dropped.line).toBeUndefined();
    expect(dropped.jobTrigger).toBe(true);
    expect(dropped.content).toContain('Delivery updates');
  });
});
