// One-release translation of the old `scheme` triggers, and the retirement of
// the `tap` trigger.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { JobCreateBody, JobPatchBody, Job, WEBHOOK_PRESETS } from '@patch/wire/jobs';
import { JobStore } from '../src/jobs/store.js';
import { upgradeLegacyBody, upgradeStoredJob } from '../src/jobs/webhook/legacy.js';

const ACTION = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' };
const trigger = (scheme: string, extra: object = {}) => ({
  type: 'webhook',
  scheme,
  secret: 's',
  ...extra,
});

describe('legacy schemes', () => {
  const triggerOf = (scheme: string) =>
    (
      upgradeLegacyBody({ name: 'n', trigger: trigger(scheme), action: ACTION }) as {
        trigger: unknown;
      }
    ).trigger;

  it.each([
    ['none', { type: 'none' }],
    ['bearer', { type: 'token', from: { in: 'header', name: 'authorization' }, prefix: 'Bearer ' }],
    [
      'hmac-sha256',
      { type: 'signature', header: 'x-patch-signature', hash: 'sha256', encoding: 'hex' },
    ],
    [
      'github',
      {
        type: 'signature',
        header: 'x-hub-signature-256',
        hash: 'sha256',
        encoding: 'hex',
        prefix: 'sha256=',
      },
    ],
    [
      'stripe',
      {
        type: 'signature',
        header: 'stripe-signature',
        prefix: 'v1=',
        separator: ',',
        tolerance: 300,
      },
    ],
    [
      'todoist',
      { type: 'signature', header: 'x-todoist-hmac-sha256', hash: 'sha256', encoding: 'base64' },
    ],
  ])('%s becomes a check, and the result is a valid job body', (scheme, check) => {
    const t = triggerOf(scheme) as { check: unknown; secret: string; scheme?: string };
    expect(t).not.toHaveProperty('address');
    expect(t.check).toMatchObject(check);
    expect(t.scheme).toBeUndefined();
    expect(t.secret).toBe('s');
    expect(JobCreateBody.safeParse({ name: 'n', trigger: t, action: ACTION }).success).toBe(true);
  });

  it('keeps the legacy checks identical to the presets they became', () => {
    for (const id of ['github', 'stripe', 'todoist']) {
      const t = triggerOf(id) as { check: unknown; preset: string };
      expect(t.preset).toBe(id);
      expect(t.check).toEqual(WEBHOOK_PRESETS.find((p) => p.id === id)!.check);
    }
  });

  it('marks a stored todoist job shared (it joins the sender address) but not a client body', () => {
    const job = { name: 'n', trigger: trigger('todoist'), action: ACTION };
    expect(upgradeStoredJob(job)).toMatchObject({ trigger: { shared: true } });
    expect(triggerOf('todoist')).not.toHaveProperty('shared');
    expect(upgradeStoredJob({ ...job, trigger: trigger('github') })).not.toMatchObject({
      trigger: { shared: true },
    });
  });

  it('rewrites github.event and github.delivery in the filter, prompt and keys of a former github job', () => {
    const job = upgradeLegacyBody({
      name: 'n',
      trigger: trigger('github'),
      filter: 'github.event = "push" and github.delivery != ""',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/x',
        prompt: 'A {{github.event}} / {{payload.github.x}} plain github.event text',
        key: '{{github.delivery}}',
      },
    }) as { filter: string; action: { prompt: string; key: string } };
    expect(job.filter).toBe(
      'headers."x-github-event" = "push" and headers."x-github-delivery" != ""',
    );
    expect(job.action.key).toBe('{{headers.x-github-delivery}}');
    expect(job.action.prompt).toBe(
      'A {{headers.x-github-event}} / {{payload.github.x}} plain github.event text',
    );
  });

  it('leaves other jobs alone, and an unknown scheme for the schema to refuse', () => {
    const cron = {
      name: 'n',
      trigger: { type: 'cron', expression: '* * * * *' },
      filter: 'github.event',
      action: ACTION,
    };
    expect(upgradeLegacyBody(cron)).toBe(cron);
    const odd = { name: 'n', trigger: trigger('carrier-pigeon'), action: ACTION };
    expect(JobCreateBody.safeParse(upgradeLegacyBody(odd)).success).toBe(false);
  });
});

describe('the tap trigger', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-webhook-legacy-'));
    mkdirSync(join(dir, 'jobs'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const stored = (id: string, trig: object, extra: object = {}) => ({
    id,
    name: 'listener',
    enabled: true,
    trigger: trig,
    filter: null,
    action: ACTION,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
  const open = () =>
    new JobStore({ dataDir: dir, logger: pino({ level: 'silent' }), watch: false });

  it('is no longer a trigger anyone can write', () => {
    const tap = { type: 'tap', jobId: 'j_a' };
    expect(JobCreateBody.safeParse({ name: 'n', trigger: tap, action: ACTION }).success).toBe(
      false,
    );
    expect(JobPatchBody.safeParse({ trigger: tap }).success).toBe(false);
  });

  it('is read as a switched-off job that says why', () => {
    writeFileSync(
      join(dir, 'jobs', 'j_01M9K8BGXY9G2PPKYZ9QGDX1ZW.json'),
      JSON.stringify(stored('j_01M9K8BGXY9G2PPKYZ9QGDX1ZW', { type: 'tap', jobId: 'j_hook' })),
    );
    const store = open();
    const job = store.get('j_01M9K8BGXY9G2PPKYZ9QGDX1ZW')!;
    expect(job.enabled).toBe(false);
    expect(job.problem).toBe(
      "This job listened to another job's webhook, which Patch no longer supports. Give it its own webhook.",
    );
    expect(Job.safeParse(job).success).toBe(true);
  });

  it('cannot be switched back on until it has its own webhook', () => {
    writeFileSync(
      join(dir, 'jobs', 'j_01M9K8BGXY9G2PPKYZ9QGDX1ZW.json'),
      JSON.stringify(stored('j_01M9K8BGXY9G2PPKYZ9QGDX1ZW', { type: 'tap', jobId: 'j_hook' })),
    );
    const store = open();
    expect(() => store.enable('j_01M9K8BGXY9G2PPKYZ9QGDX1ZW')).toThrow(/no longer supports/);
    const fixed = store.patch('j_01M9K8BGXY9G2PPKYZ9QGDX1ZW', {
      trigger: {
        type: 'webhook',
        check: { type: 'token', from: { in: 'header', name: 'x-k' } },
        secret: 's',
      },
    });
    expect(fixed.problem).toBeUndefined();
    expect(store.enable('j_01M9K8BGXY9G2PPKYZ9QGDX1ZW').enabled).toBe(true);
  });

  it('reads an old scheme job as a check', () => {
    writeFileSync(
      join(dir, 'jobs', 'j_01M9K8BGXY9G2PPKYZ9QGDX1ZX.json'),
      JSON.stringify(
        stored('j_01M9K8BGXY9G2PPKYZ9QGDX1ZX', trigger('github'), {
          filter: 'github.event = "push"',
        }),
      ),
    );
    const store = open();
    const job = store.get('j_01M9K8BGXY9G2PPKYZ9QGDX1ZX')!;
    expect(job.trigger).toEqual({ type: 'webhook', address: 'j_01M9K8BGXY9G2PPKYZ9QGDX1ZX' });
    expect(store.getAddress('j_01M9K8BGXY9G2PPKYZ9QGDX1ZX')).toMatchObject({
      preset: 'github',
      check: { type: 'signature' },
    });
    expect(job.filter).toBe('headers."x-github-event" = "push"');
  });

  it('upgradeStoredJob leaves a current job as it is', () => {
    const job = stored('j_new', { type: 'webhook', address: 'j_new' });
    expect(upgradeStoredJob(job)).toBe(job);
  });
});
