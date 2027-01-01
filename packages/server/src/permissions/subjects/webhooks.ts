import { armsHandshake } from '@patch/wire/jobs';
import {
  field,
  named,
  need,
  textField,
  without,
  wordsOf,
  type AgentRequest,
  type Lookups,
  type Subject,
} from '../stance.js';

type Kind = 'webhook' | 'group';
const ofRoute = (kind: Kind, { params }: AgentRequest, look: Lookups): string => {
  const id = params['id']!;
  return named(kind === 'webhook' ? look.webhook(id) : look.webhookGroup(id), id);
};

export const readWebhooks: Subject = () =>
  need('webhook.see', { what: 'The webhooks and their settings' }, { freeInOrdinary: true });

export const readWebhook: Subject = (req, look) =>
  need('webhook.see', { webhook: ofRoute('webhook', req, look), what: 'Its settings' });

export const readRequests =
  (kind: Kind): Subject =>
  (req, look) =>
    need('webhook.see', { webhook: ofRoute(kind, req, look), what: 'The requests it received' });

export const readJobRequests: Subject = ({ params }, look) => {
  const id = params['id']!;
  return need('webhook.see', {
    webhook: `The job ${named(look.job(id), id)}`,
    what: 'The requests it received',
  });
};

export const readRequest: Subject = ({ params }, look) => {
  const id = params['requestId']!;
  return need('webhook.see', { webhook: look.webhookOfRequest(id), what: `Request ${id}` });
};

const SECRETS = ['secret'];

export const createWebhook: Subject = ({ body }) =>
  need('webhook.change', {
    webhook: textField(body, 'name'),
    change: armsHandshake((body ?? {}) as object)
      ? 'Create a webhook and arm its handshake'
      : 'Create a webhook',
    value: wordsOf(without(body, SECRETS)),
  });

export const armWebhook: Subject = (req, look) =>
  need('webhook.change', { webhook: ofRoute('webhook', req, look), change: 'Arm its handshake' });

export const createGroup: Subject = ({ body }) =>
  need('webhook.change', {
    webhook: textField(body, 'name'),
    change: 'Create a group',
    value: wordsOf(field(body, 'addresses')),
  });

export const changeWebhook =
  (change: string, kind: Kind = 'webhook'): Subject =>
  (req, look) =>
    need('webhook.change', {
      webhook: ofRoute(kind, req, look),
      change,
      value: wordsOf(without(req.body, SECRETS)),
    });

export const stopSubscription: Subject = ({ params }, look) =>
  need('webhook.change', {
    webhook: named(look.job(params['jobId']!), params['jobId']!),
    change: 'Stop a subscription',
  });
