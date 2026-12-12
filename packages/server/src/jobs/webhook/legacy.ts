// LEGACY, one release: jobs and requests written before webhook checks were
// settings name a `scheme`. This is the only place those names, and the
// senders they were written for, appear in server code. Delete with the
// release after the one that ships it.

import type { WebhookCheck } from '@patch/wire/jobs';

const LEGACY: Record<string, { check: WebhookCheck; shared?: true; preset?: string }> = {
  none: { check: { type: 'none' } },
  bearer: {
    check: { type: 'token', from: { in: 'header', name: 'authorization' }, prefix: 'Bearer ' },
  },
  'hmac-sha256': {
    check: { type: 'signature', header: 'x-patch-signature', hash: 'sha256', encoding: 'hex' },
  },
  github: {
    preset: 'github',
    check: {
      type: 'signature',
      header: 'x-hub-signature-256',
      hash: 'sha256',
      encoding: 'hex',
      prefix: 'sha256=',
    },
  },
  stripe: {
    preset: 'stripe',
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
  todoist: {
    preset: 'todoist',
    shared: true,
    check: {
      type: 'signature',
      header: 'x-todoist-hmac-sha256',
      hash: 'sha256',
      encoding: 'base64',
    },
  },
};

const TAP_PROBLEM =
  "This job listened to another job's webhook, which Patch no longer supports. Give it its own webhook.";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Formerly-injected `github.event` / `github.delivery`, now plain headers. */
function rewriteGithub(text: unknown, inTagsOnly: boolean): unknown {
  if (typeof text !== 'string') return text;
  const swap = (s: string, filter: boolean): string =>
    s
      .replace(/\bgithub\.event\b/g, filter ? 'headers."x-github-event"' : 'headers.x-github-event')
      .replace(
        /\bgithub\.delivery\b/g,
        filter ? 'headers."x-github-delivery"' : 'headers.x-github-delivery',
      );
  return inTagsOnly ? text.replace(/\{\{[^}]*\}\}/g, (tag) => swap(tag, false)) : swap(text, true);
}

function rewriteGithubUses(job: Obj): Obj {
  const action = isObj(job['action']) ? job['action'] : undefined;
  const queueing = isObj(job['queueing']) ? job['queueing'] : undefined;
  return {
    ...job,
    ...('filter' in job ? { filter: rewriteGithub(job['filter'], false) } : {}),
    ...(action
      ? {
          action: {
            ...action,
            ...('prompt' in action ? { prompt: rewriteGithub(action['prompt'], true) } : {}),
            ...('key' in action ? { key: rewriteGithub(action['key'], true) } : {}),
          },
        }
      : {}),
    ...(queueing && 'key' in queueing
      ? { queueing: { ...queueing, key: rewriteGithub(queueing['key'], true) } }
      : {}),
  };
}

/**
 * A job or body whose webhook trigger names a `scheme`, rewritten to the check it meant.
 * A job read from disk keeps `shared`, which says which address it joins (migrate-addresses.ts);
 * a body from a client does not: it asks for a new address like any other.
 */
export function upgradeLegacyBody<T>(body: T, keepShared = false): T {
  if (!isObj(body) || !isObj(body['trigger'])) return body;
  const trigger = body['trigger'];
  if (trigger['type'] !== 'webhook' || !('scheme' in trigger)) return body;
  const { scheme, ...rest } = trigger;
  const entry = typeof scheme === 'string' ? LEGACY[scheme] : undefined;
  // An unknown scheme is left for the schema to refuse.
  if (!entry) return body;
  const next = {
    ...body,
    trigger: {
      ...rest,
      check: entry.check,
      ...(entry.shared && keepShared ? { shared: true } : {}),
      ...(entry.preset ? { preset: entry.preset } : {}),
    },
  };
  return (scheme === 'github' ? rewriteGithubUses(next) : next) as T;
}

/** A job read from disk: legacy schemes upgraded, and a `tap` job switched off with the reason. */
export function upgradeStoredJob(raw: unknown): unknown {
  if (isObj(raw) && isObj(raw['trigger']) && raw['trigger']['type'] === 'tap') {
    return {
      ...raw,
      enabled: false,
      problem: TAP_PROBLEM,
      trigger: { type: 'webhook', check: { type: 'none' } },
    };
  }
  return upgradeLegacyBody(raw, true);
}
