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
  /** Fields the sender puts in headers, read as `<preset id>.<field>` alongside `payload`. */
  named?: Record<string, string>;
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
    named: { event: 'x-github-event', delivery: 'x-github-delivery' },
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
    code: z.enum([
      'missing',
      'mismatch',
      'stale',
      'malformed',
      'no-secret',
      /** A secret was offered outside the address's handshake window. */
      'handshake-closed',
      /** The address already remembers as many deliveries as it can hold. */
      'replay-memory-full',
    ]),
    /** The header, query or body name the code is about. */
    field: z.string().optional(),
  })
  .strict();
export type WebhookRejection = z.infer<typeof WebhookRejection>;

/**
 * The signature a request carried and the text it should have signed. `expected` is only in what
 * an older server kept: it is a valid signature for the caller's own body, so it is no longer written.
 */
export const WebhookSignatureDetail = z
  .object({ received: z.string(), expected: z.string().optional(), signedText: z.string() })
  .strict();
export type WebhookSignatureDetail = z.infer<typeof WebhookSignatureDetail>;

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
    signature: WebhookSignatureDetail.optional(),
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

/** The old secret kept valid after a rotation, so the sender can be changed without losing requests. */
export const PreviousSecret = z
  .object({ secret: z.string().min(1), until: z.number().int() })
  .strict();
export type PreviousSecret = z.infer<typeof PreviousSecret>;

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
    /** Made on its own (Jobs → Webhooks, `patch_webhook_create`): it stays until deleted, whatever jobs come and go. */
    standalone: z.boolean().optional(),
    /** The groups it is in (`WebhookGroup.id`). Absent: none. */
    groups: z.array(z.string().min(1)).optional(),
    /** The secret before the last rotation, still accepted until `until` (epoch ms). */
    previousSecret: PreviousSecret.optional(),
    /** Until when (epoch ms) a `saveSecret` handshake may hand over the secret. Absent: it may not. */
    handshakeUntil: z.number().int().optional(),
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

/** How long an address takes a `saveSecret` handshake for, from when it is made or re-armed. */
export const HANDSHAKE_WINDOW_MS = 15 * 60_000;

/**
 * Whether an address can tell a delivery sent again from a new one. It can when its check signs a
 * timestamp and sets how old one may be: each delivery is then remembered until it would be refused
 * as stale. Any other check has nothing that ends a delivery's life, so a copy of a genuine request
 * is taken as another genuine request.
 */
export function replayOf(check: WebhookCheck): 'remembered' | 'undetectable' {
  return check.type === 'signature' &&
    check.timestamp !== undefined &&
    check.tolerance !== undefined &&
    (check.content ?? '{body}').includes('{timestamp}')
    ? 'remembered'
    : 'undetectable';
}

/** How long a rotated-out secret keeps working. */
export const KEEP_OLD_FOR = ['none', '1h', '24h', '7d'] as const;
export const KeepOldFor = z.enum(KEEP_OLD_FOR);
export type KeepOldFor = z.infer<typeof KeepOldFor>;
export const KEEP_OLD_FOR_MS: Record<KeepOldFor, number> = {
  none: 0,
  '1h': 3_600_000,
  '24h': 86_400_000,
  '7d': 604_800_000,
};

/** A new address made on its own (`POST /api/addresses`): a sender preset, a bearer token, or any other check. */
export const WebhookAddressCreate = z
  .object({
    name: z.string().min(1),
    /** A preset id (`webhookPreset`); fills the check. Exactly one of `preset`, `bearer`, `check`. */
    preset: z.string().min(1).optional(),
    /** `Authorization: Bearer <secret>`. */
    bearer: z.literal(true).optional(),
    /** Any other check (`other`). */
    check: WebhookCheck.optional(),
    /** The sender's own secret, for a sender that makes it itself. Omitted: one is generated. */
    secret: z.string().min(1).optional(),
    /** With `check`: for a sender that verifies the receiver first. */
    handshake: WebhookHandshake.optional(),
    /** Group ids to put it in. */
    groups: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type WebhookAddressCreate = z.infer<typeof WebhookAddressCreate>;

export const WebhookRotate = z.object({ keepOldFor: KeepOldFor.optional() }).strict();
export type WebhookRotate = z.infer<typeof WebhookRotate>;

/** A named set of addresses (spec/08 § Webhook groups). */
export const WebhookGroup = z
  .object({ id: z.string().min(1), name: z.string().min(1), createdAt: z.number().int() })
  .strict();
export type WebhookGroup = z.infer<typeof WebhookGroup>;

/** A group as listed: its addresses and how many jobs and subscriptions listen on it. */
export const WebhookGroupView = WebhookGroup.extend({
  addresses: z.array(z.string()),
  jobCount: z.number().int(),
}).strict();
export type WebhookGroupView = z.infer<typeof WebhookGroupView>;

export const WebhookGroupCreate = z
  .object({ name: z.string().min(1), addresses: z.array(z.string().min(1)).optional() })
  .strict();
export type WebhookGroupCreate = z.infer<typeof WebhookGroupCreate>;
export const WebhookGroupPatch = z.object({ name: z.string().min(1) }).strict();
export type WebhookGroupPatch = z.infer<typeof WebhookGroupPatch>;
/** Addresses to put in, or take out of, a group. */
export const WebhookGroupMembers = z
  .object({ addresses: z.array(z.string().min(1)).min(1) })
  .strict();
export type WebhookGroupMembers = z.infer<typeof WebhookGroupMembers>;

/** What became of one logged request: it passed, was turned away, was a sender's handshake, or was a delivery already taken. */
export const WebhookRequestOutcome = z.enum(['accepted', 'rejected', 'handshake', 'duplicate']);
export type WebhookRequestOutcome = z.infer<typeof WebhookRequestOutcome>;

/** A job or chat a request reached: its filter passed. */
export const WebhookReached = z
  .object({
    jobId: z.string().min(1),
    /** The job's name when it was logged; a subscription's is its description. */
    name: z.string().optional(),
    /** The chat a `message` action (or the subscription) delivers into. */
    chatId: z.string().min(1).optional(),
    subscription: z.boolean().optional(),
    status: z.string(),
  })
  .strict();
export type WebhookReached = z.infer<typeof WebhookReached>;

/** One logged request (spec/08 § Request log). Proof headers are `••••`. */
export const WebhookRequest = z
  .object({
    id: z.string().min(1),
    addressId: z.string().min(1),
    /** The address's name when it was read. */
    addressName: z.string().optional(),
    at: z.number().int(),
    outcome: WebhookRequestOutcome,
    rejected: WebhookRejection.optional(),
    /** What a signature check compared, on a rejection that compared one. */
    signature: WebhookSignatureDetail.optional(),
    method: z.string(),
    headers: z.record(z.string(), z.string()),
    /** The body as received, to 256 KB; cut to 2 KB in a list. */
    body: z.string(),
    /** The body was cut: at 256 KB when logged, or at 2 KB in a list. */
    bodyTruncated: z.boolean().optional(),
    /** The full size of the body in bytes. */
    bodyBytes: z.number().int().nonnegative(),
    reached: z.array(WebhookReached),
  })
  .strict();
export type WebhookRequest = z.infer<typeof WebhookRequest>;

export const WEBHOOK_REQUEST_DEFAULT_LIMIT = 20;
export const WEBHOOK_REQUEST_MAX_LIMIT = 100;

/** Query string of `GET /api/addresses/:id/requests` and `GET /api/webhook-groups/:id/requests`. */
export const WebhookRequestQuery = z
  .object({
    /** JSONata over `{ payload, headers, now }`. */
    filter: z.string().min(1).optional(),
    /** ISO time, or epoch ms: only requests after it. */
    since: z.union([z.string().min(1), z.number()]).optional(),
    /** Just the most recent N (at most 100); replaces `limit` and `cursor`. */
    last: z.coerce.number().int().min(1).max(WEBHOOK_REQUEST_MAX_LIMIT).optional(),
    limit: z.coerce.number().int().min(1).max(WEBHOOK_REQUEST_MAX_LIMIT).optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();
export type WebhookRequestQuery = z.infer<typeof WebhookRequestQuery>;

/** A page of the log, newest first. `total` is every request that matches, not the page. */
export const WebhookRequestPage = z
  .object({
    requests: z.array(WebhookRequest),
    total: z.number().int().nonnegative(),
    /** Pass as `cursor` for the next page; absent on the last. */
    nextCursor: z.string().optional(),
  })
  .strict();
export type WebhookRequestPage = z.infer<typeof WebhookRequestPage>;

/** Which chats may read secrets and the log, subscribe, and change webhooks (spec/08 § Chat access). */
export const WebhookAccess = z
  .object({ mode: z.enum(['any', 'list']), chatIds: z.array(z.string().min(1)) })
  .strict();
export type WebhookAccess = z.infer<typeof WebhookAccess>;
export const DEFAULT_WEBHOOK_ACCESS: WebhookAccess = { mode: 'list', chatIds: [] };

/** A chat's subscription as the chat's tools show it. */
export const WebhookSubscription = z
  .object({
    id: z.string().min(1),
    description: z.string(),
    filter: z.string().nullable(),
    webhook: z.object({ id: z.string(), name: z.string() }).strict().optional(),
    group: z.object({ id: z.string(), name: z.string() }).strict().optional(),
    /** Waiting for the user to allow the chat; not delivering yet. */
    pending: z.boolean(),
  })
  .strict();
export type WebhookSubscription = z.infer<typeof WebhookSubscription>;

/** A subscription as the apps list it: whose it is, and when it ends if it does. */
export const WebhookSubscriptionRow = WebhookSubscription.extend({
  chatId: z.string().min(1),
  expiresAt: z.number().int().optional(),
  outsideAccess: z.enum(['granted', 'upgrade']).optional(),
}).strict();
export type WebhookSubscriptionRow = z.infer<typeof WebhookSubscriptionRow>;
