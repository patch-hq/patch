import { armsHandshake } from '@patch/wire/jobs';
import {
  field,
  named,
  need,
  textField,
  use,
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
  need('webhook.read', { what: 'The webhooks and their settings' });

export const readWebhook: Subject = (req, look) =>
  need('webhook.read', { webhook: ofRoute('webhook', req, look), what: 'Its settings' });

export const readRequests =
  (kind: Kind): Subject =>
  (req, look) =>
    need('webhook.read', { webhook: ofRoute(kind, req, look), what: 'The requests it received' });

export const readJobRequests: Subject = ({ params }, look) => {
  const id = params['id']!;
  return need('webhook.read', {
    webhook: `The job ${named(look.job(id), id)}`,
    what: 'The requests it received',
  });
};

export const readRequest: Subject = ({ params }, look) => {
  const id = params['requestId']!;
  return need('webhook.read', { webhook: look.webhookOfRequest(id), what: `Request ${id}` });
};

const SECRETS = ['secret'];

export const createWebhook: Subject = ({ body }) => {
  const webhook = textField(body, 'name');
  const value = wordsOf(without(body, SECRETS));
  return {
    uses: [
      use('webhook.change', { webhook, change: 'Create a webhook', value }),
      ...(armsHandshake((body ?? {}) as object) ? [use('webhook.handshake', { webhook })] : []),
    ],
    shows: 'all',
  };
};

export const armWebhook: Subject = (req, look) =>
  need('webhook.handshake', { webhook: ofRoute('webhook', req, look) });

export const createGroup: Subject = ({ body }) =>
  need(
    'webhook.change',
    {
      webhook: textField(body, 'name'),
      change: 'Create a group',
      value: wordsOf(field(body, 'addresses')),
    },
    { shows: ['name', 'addresses'] },
  );

export const changeWebhook =
  (change: string, kind: Kind = 'webhook'): Subject =>
  (req, look) =>
    need(
      'webhook.change',
      {
        webhook: ofRoute(kind, req, look),
        change,
        value: wordsOf(without(req.body, SECRETS)),
      },
      { shows: 'all' },
    );
