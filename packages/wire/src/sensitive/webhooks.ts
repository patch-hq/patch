import { action, optStr, quote, str, strict, text } from './define.js';

export const WEBHOOK_ACTIONS = {
  'webhook.read': action({
    area: 'webhooks',
    title: 'Read what a webhook received',
    subject: strict({ webhook: optStr, what: str }),
    details: (s) => [...text('Webhook', s.webhook), ...text('Reads', s.what)],
  }),
  'webhook.change': action({
    area: 'webhooks',
    title: 'Change webhooks',
    subject: strict({ webhook: optStr, change: str, value: optStr }),
    details: (s) => [
      ...text('Webhook', s.webhook),
      ...text('Change', s.change),
      ...quote('To', s.value),
    ],
  }),
  'webhook.handshake': action({
    area: 'webhooks',
    everyTime: () => true,
    title: "Let whoever posts first set a webhook's secret",
    subject: strict({ webhook: optStr }),
    details: (s) => text('Webhook', s.webhook),
  }),
  'webhook.subscribe': action({
    area: 'webhooks',
    title: 'Wake this chat when a webhook arrives',
    subject: strict({ target: str, filter: optStr, description: optStr }),
    details: (s) => [
      ...text('Webhook', s.target),
      ...quote('Filter', s.filter),
      ...quote('Reason', s.description),
    ],
  }),
  'webhook.secret': action({
    area: 'webhooks',
    title: "Show a webhook's secret",
    subject: strict({ webhook: str }),
    details: (s) => text('Webhook', s.webhook),
  }),
} as const;
