// How a webhook job proves a request is genuine, and the presets that fill the
// settings in for a known sender. Plain data, shared by the server, web, phone
// and CLI so a preset means the same thing everywhere.

import { z } from 'zod';

/** Where a value is read from. `key` picks one `key=value` entry out of a header. */
export const WebhookSource = z
  .object({
    in: z.enum(['header', 'query', 'body']),
    /** Header or query name, or a dotted path into the JSON body. */
    name: z.string().min(1),
    key: z.string().min(1).optional(),
  })
  .strict();
export type WebhookSource = z.infer<typeof WebhookSource>;

export const WebhookCheck = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z
    .object({
      type: z.literal('token'),
      from: WebhookSource,
      /** Text the value starts with, removed before comparing (`Bearer `). */
      prefix: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('signature'),
      header: z.string().min(1),
      hash: z.enum(['sha256', 'sha1', 'sha512']),
      encoding: z.enum(['hex', 'base64']),
      /** Text each signature starts with (`sha256=`). */
      prefix: z.string().optional(),
      /** The signed text, over {body} {timestamp} {id} {url} {method}. Default `{body}`. */
      content: z.string().min(1).optional(),
      timestamp: z
        .object({ source: WebhookSource, unit: z.enum(['seconds', 'milliseconds']) })
        .strict()
        .optional(),
      id: WebhookSource.optional(),
      /** Seconds a timestamp may differ from now. */
      tolerance: z.number().int().min(1).optional(),
      /** The header may hold several signatures split by this. */
      separator: z.string().min(1).optional(),
      /** How the secret is turned into the key. Default: the text as typed. */
      secretFormat: z
        .object({
          encoding: z.enum(['text', 'base64']),
          /** Text the secret starts with, removed before decoding (`whsec_`). */
          strip: z.string().min(1).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);
export type WebhookCheck = z.infer<typeof WebhookCheck>;

export const WebhookHandshake = z.discriminatedUnion('type', [
  /** A request whose body field `when.field` is `when.is` is answered with the body field `value`. */
  z
    .object({
      type: z.literal('echo'),
      when: z.object({ field: z.string().min(1), is: z.string().min(1) }).strict(),
      value: z.string().min(1),
      reply: z.enum(['text', 'json']),
    })
    .strict(),
  /** While the job has no secret, a request carrying body field `field` saves it as the secret. */
  z.object({ type: z.literal('saveSecret'), field: z.string().min(1) }).strict(),
]);
export type WebhookHandshake = z.infer<typeof WebhookHandshake>;

export interface WebhookPreset {
  id: string;
  label: string;
  /** Who picks the secret: you (Generate is offered), the sender, or it arrives in the handshake. */
  secret: 'choose' | 'provided' | 'handshake';
  check: WebhookCheck;
  handshake?: WebhookHandshake;
  /** What one chat per item is keyed on, as a template over the request. */
  itemKey?: string;
}

const bodyField = (name: string): WebhookSource => ({ in: 'body', name });
const header = (name: string): WebhookSource => ({ in: 'header', name });

const standard = (prefix: string): WebhookCheck => ({
  type: 'signature',
  header: `${prefix}-signature`,
  hash: 'sha256',
  encoding: 'base64',
  prefix: 'v1,',
  separator: ' ',
  content: '{id}.{timestamp}.{body}',
  id: header(`${prefix}-id`),
  timestamp: { source: header(`${prefix}-timestamp`), unit: 'seconds' },
  tolerance: 300,
  secretFormat: { encoding: 'base64', strip: 'whsec_' },
});

/** In the order the picker lists them. */
export const WEBHOOK_PRESETS: readonly WebhookPreset[] = [
  {
    id: 'github',
    label: 'GitHub',
    secret: 'choose',
    check: {
      type: 'signature',
      header: 'x-hub-signature-256',
      hash: 'sha256',
      encoding: 'hex',
      prefix: 'sha256=',
    },
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    secret: 'choose',
    check: { type: 'token', from: header('x-gitlab-token') },
  },
  {
    id: 'homeassistant',
    label: 'Home Assistant',
    secret: 'choose',
    check: { type: 'token', from: header('authorization'), prefix: 'Bearer ' },
  },
  {
    id: 'linear',
    label: 'Linear',
    secret: 'provided',
    check: {
      type: 'signature',
      header: 'linear-signature',
      hash: 'sha256',
      encoding: 'hex',
      timestamp: { source: bodyField('webhookTimestamp'), unit: 'milliseconds' },
      tolerance: 60,
    },
  },
  {
    id: 'notion',
    label: 'Notion',
    secret: 'handshake',
    check: {
      type: 'signature',
      header: 'x-notion-signature',
      hash: 'sha256',
      encoding: 'hex',
      prefix: 'sha256=',
    },
    handshake: { type: 'saveSecret', field: 'verification_token' },
  },
  {
    id: 'slack',
    label: 'Slack',
    secret: 'provided',
    check: {
      type: 'signature',
      header: 'x-slack-signature',
      hash: 'sha256',
      encoding: 'hex',
      prefix: 'v0=',
      content: 'v0:{timestamp}:{body}',
      timestamp: { source: header('x-slack-request-timestamp'), unit: 'seconds' },
      tolerance: 300,
    },
    handshake: {
      type: 'echo',
      when: { field: 'type', is: 'url_verification' },
      value: 'challenge',
      reply: 'text',
    },
  },
  {
    id: 'standardwebhooks',
    label: 'Standard Webhooks',
    secret: 'provided',
    check: standard('webhook'),
  },
  {
    id: 'stripe',
    label: 'Stripe',
    secret: 'provided',
    check: {
      type: 'signature',
      header: 'stripe-signature',
      hash: 'sha256',
      encoding: 'hex',
      prefix: 'v1=',
      separator: ',',
      content: '{timestamp}.{body}',
      timestamp: { source: { in: 'header', name: 'stripe-signature', key: 't' }, unit: 'seconds' },
      tolerance: 300,
    },
  },
  { id: 'svix', label: 'Svix', secret: 'provided', check: standard('svix') },
  {
    id: 'telegram',
    label: 'Telegram',
    secret: 'choose',
    check: { type: 'token', from: header('x-telegram-bot-api-secret-token') },
  },
  {
    id: 'todoist',
    label: 'Todoist',
    secret: 'provided',
    itemKey: '{{payload.event_data.id}}',
    check: {
      type: 'signature',
      header: 'x-todoist-hmac-sha256',
      hash: 'sha256',
      encoding: 'base64',
    },
  },
];

export function webhookPreset(id: string | undefined): WebhookPreset | undefined {
  return WEBHOOK_PRESETS.find((p) => p.id === id);
}

/** Why a request was turned away; the editor words each in plain language. */
export const WebhookRejection = z
  .object({
    code: z.enum(['missing', 'mismatch', 'stale', 'malformed', 'no-secret']),
    /** The header, query or body name the code is about. */
    field: z.string().optional(),
  })
  .strict();
export type WebhookRejection = z.infer<typeof WebhookRejection>;

/** The most recent request that passed, or was turned away, as the job saw it. */
export const WebhookLastRequest = z
  .object({
    at: z.number().int(),
    rejected: WebhookRejection.optional(),
    /** What the filter and handshake did with a request that passed. */
    handled: z.enum(['fired', 'filtered-out', 'handshake', 'error']).optional(),
    method: z.string(),
    /** Lower-cased, with the check's own headers, authorization and cookie removed. */
    headers: z.record(z.string(), z.string()),
    /** The start of the body as received. */
    body: z.string(),
    bodyTruncated: z.boolean().optional(),
    /** Present on a rejection that compared signatures. */
    signature: z
      .object({ received: z.string(), expected: z.string(), signedText: z.string() })
      .strict()
      .optional(),
  })
  .strict();
export type WebhookLastRequest = z.infer<typeof WebhookLastRequest>;

export const WebhookLast = z
  .object({
    received: WebhookLastRequest.optional(),
    rejected: WebhookLastRequest.optional(),
  })
  .strict();
export type WebhookLast = z.infer<typeof WebhookLast>;

/**
 * An address: where a sender posts, and how the request is shown to be genuine.
 * Owned by the account; any number of jobs listen on one. Its URL is
 * `/api/webhooks/<id>`.
 */
export const WebhookAddress = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    /** The sender picked in the editor; it only pre-fills the check. */
    preset: z.string().min(1).optional(),
    /** The secret the check uses. Required by every check but `none`. */
    secret: z.string().min(1).optional(),
    check: WebhookCheck,
    handshake: WebhookHandshake.optional(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .strict();
export type WebhookAddress = z.infer<typeof WebhookAddress>;

/** An address as listed: with how many jobs listen on it. */
export const WebhookAddressView = WebhookAddress.extend({ jobCount: z.number().int() }).strict();
export type WebhookAddressView = z.infer<typeof WebhookAddressView>;

/** Changes to an address; they apply to every job on it. `null` clears. */
export const WebhookAddressPatch = z
  .object({
    name: z.string().min(1).optional(),
    preset: z.string().min(1).nullable().optional(),
    secret: z.string().min(1).nullable().optional(),
    check: WebhookCheck.optional(),
    handshake: WebhookHandshake.nullable().optional(),
  })
  .strict();
export type WebhookAddressPatch = z.infer<typeof WebhookAddressPatch>;
