import { describe, it, expect } from 'vitest';
import {
  JobCreateBody,
  WEBHOOK_PRESETS,
  WebhookCheck,
  WebhookHandshake,
  webhookPreset,
} from '../src/jobs.js';

describe('webhook presets', () => {
  it.each(WEBHOOK_PRESETS.map((p) => [p.id, p] as const))('%s is a valid check', (_id, p) => {
    expect(WebhookCheck.safeParse(p.check).success).toBe(true);
    if (p.handshake) expect(WebhookHandshake.safeParse(p.handshake).success).toBe(true);
  });

  it('lists the senders the editor offers, in order', () => {
    expect(WEBHOOK_PRESETS.map((p) => p.label)).toEqual([
      'GitHub',
      'GitLab',
      'Home Assistant',
      'Linear',
      'Notion',
      'Slack',
      'Standard Webhooks',
      'Stripe',
      'Svix',
      'Telegram',
      'Todoist',
    ]);
  });

  it('a preset becomes a job body, and a retired field is refused', () => {
    const trigger = {
      type: 'webhook',
      check: webhookPreset('slack')!.check,
      secret: 's',
      preset: 'slack',
    };
    const action = { type: 'spawn', hostId: 'h', folder: '/x', prompt: 'p' };
    expect(JobCreateBody.safeParse({ name: 'n', trigger, action }).success).toBe(true);
    expect(
      JobCreateBody.safeParse({ name: 'n', trigger: { ...trigger, scheme: 'github' }, action })
        .success,
    ).toBe(false);
  });
});
