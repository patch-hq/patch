// A webhook job held its own check and secret. They belong to an address the job listens on, which takes the last
// part of the URL the job already had as its id, so the sender keeps posting to the same place.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { editJsonIn, isRecord, writeJson, type Raw } from './saved-json.js';
import type { Upgrade } from './index.js';

interface Scheme {
  check: Raw;
  /** The sender it was written for. */
  preset?: string;
  /** Every job with it listened on one URL, named after the sender. */
  shared?: true;
}

const SCHEMES: Record<string, Scheme> = {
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

/** `github.event` and `github.delivery` were put in the payload by Patch; they are read from the headers. */
function githubHeaders(text: unknown, inTagsOnly: boolean): unknown {
  if (typeof text !== 'string') return text;
  const swap = (s: string, quote: string): string =>
    s.replace(
      /\bgithub\.(event|delivery)\b/g,
      (_, name: string) => `headers.${quote}x-github-${name}${quote}`,
    );
  return inTagsOnly ? text.replace(/\{\{[^}]*\}\}/g, (tag) => swap(tag, '')) : swap(text, '"');
}

const inTags = (holder: unknown, keys: string[]): unknown =>
  isRecord(holder)
    ? Object.fromEntries(
        Object.entries(holder).map(([k, v]) => [k, keys.includes(k) ? githubHeaders(v, true) : v]),
      )
    : holder;

function fromGithub(job: Raw): Raw {
  return {
    ...job,
    ...('filter' in job ? { filter: githubHeaders(job['filter'], false) } : {}),
    ...('action' in job ? { action: inTags(job['action'], ['prompt', 'key']) } : {}),
    ...('queueing' in job ? { queueing: inTags(job['queueing'], ['key']) } : {}),
  };
}

/** The trigger with a check in place of the scheme that named one; null for a job that is not such a webhook. */
function withCheck(job: Raw): { job: Raw; trigger: Raw } | null {
  const trigger = job['trigger'];
  if (!isRecord(trigger)) return null;
  if (trigger['type'] === 'tap')
    return {
      job: { ...job, enabled: false, problem: TAP_PROBLEM },
      trigger: { check: { type: 'none' } },
    };
  // Todoist was a kind of trigger of its own before it was a scheme.
  const todoist = trigger['type'] === 'todoist';
  if (!todoist && trigger['type'] !== 'webhook') return null;
  if (isRecord(trigger['check'])) return { job, trigger };
  const name = todoist ? 'todoist' : trigger['scheme'];
  const scheme = typeof name === 'string' ? SCHEMES[name] : undefined;
  if (scheme === undefined) return null;
  return {
    job: name === 'github' ? fromGithub(job) : job,
    trigger: { ...trigger, secret: trigger['secret'] ?? trigger['clientSecret'], ...scheme },
  };
}

export const webhookAddresses: Upgrade = {
  name: 'webhooks have addresses',
  run(ctx) {
    const dir = join(ctx.accountDir(), 'addresses');
    const fileOf = (id: string): string => join(dir, `${id}.json`);
    const checksAlike = (id: string, settings: Raw): boolean => {
      if (!existsSync(fileOf(id))) return true;
      const held = JSON.parse(readFileSync(fileOf(id), 'utf8')) as Raw;
      return Object.entries(settings).every(
        ([key, value]) => JSON.stringify(held[key]) === JSON.stringify(value),
      );
    };
    editJsonIn(join(ctx.accountDir(), 'jobs'), ctx.logger, (raw) => {
      const read = withCheck(raw);
      if (read === null) return;
      const { job, trigger } = read;
      const { check, secret, handshake, preset, path } = trigger;
      const own = String(job['id']);
      const settings = { check, secret, handshake };
      let id = own;
      if (trigger['shared'] === true) {
        // A job the shared address would not check the same way keeps its own.
        const at = typeof preset === 'string' ? preset : 'shared';
        if (checksAlike(at, settings)) id = at;
      }
      const file = fileOf(id);
      if (!existsSync(file)) {
        mkdirSync(dir, { recursive: true });
        const at = Date.now();
        const name = id === own ? (job['name'] ?? id) : id[0]!.toUpperCase() + id.slice(1);
        writeJson(file, { id, name, preset, ...settings, createdAt: at, updatedAt: at });
      }
      return { ...job, trigger: { type: 'webhook', address: id, path } };
    });
  },
};
