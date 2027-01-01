// Unit-level coverage for jobs/rpc-bridge.ts's `handle()` — every op branch
// (list/get/create/patch/delete/enable/disable/runs/webhooks), the
// missing-jobId / invalid-body / not-found error paths, the unknown-op
// exhaustiveness fallback, and the JobValidationError-vs-internal-error
// catch split. Uses `attachJobsRpcBridge` directly (no HTTP, no buildAll) —
// jobs-rpc-bridge.test.ts already covers the happy-path "create over the
// host-link end to end" scenario via buildAll; this file is the exhaustive
// branch sweep for the same source file.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import {
  COMMAND_CHAT_PROTOCOL,
  AGENT_ACCESS_PROTOCOL,
  SENSITIVE_ACTIONS_PROTOCOL,
  type WireEvent,
} from '@patch/wire';
import type { JobGateTestResult } from '@patch/wire/jobs';
import { attachJobsRpcBridge, type AttachOptions } from '../src/jobs/rpc-bridge.js';
import { JobStore } from '../src/jobs/store.js';
import { JobLogs } from '../src/jobs/logs.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { JobsInterface } from '../src/jobs/types.js';

const silentLogger = pino({ level: 'silent' });

function findResponse(link: InProcessHostLink, requestId: string) {
  const reply = link.sent.find(
    (s) => s.event.type === 'patch.jobs.response' && s.event.requestId === requestId,
  );
  if (!reply || reply.event.type !== 'patch.jobs.response') {
    throw new Error(`no patch.jobs.response for requestId=${requestId}`);
  }
  return reply.event;
}

describe('attachJobsRpcBridge — every op branch', () => {
  let dir: string;
  let jobs: JobStore;
  let logs: JobLogs;
  let link: InProcessHostLink;
  let unsub: () => void;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-rpc-bridge-'));
    jobs = new JobStore({ dataDir: dir, logger: silentLogger, watch: false });
    logs = new JobLogs(dir);
    link = new InProcessHostLink();
    dispatched = [];
    answerCheck = null;
    unsub = attachJobsRpcBridge({ link, jobs, logs, dispatcher, logger: silentLogger });
  });

  let dispatched: Array<{ id: string; trigger: string | undefined }>;
  let answerCheck: ((r: JobGateTestResult) => void) | null;
  const dispatcher: AttachOptions['dispatcher'] = {
    dispatch: async (job, _payload, trigger) => {
      dispatched.push({ id: job.id, trigger });
      return { status: 'sent', id: 'f1' };
    },
    testGate: () => new Promise((resolve) => (answerCheck = resolve)),
  };
  const settle = () => new Promise((r) => setImmediate(r));

  it('op=run fires the job by hand and answers with its fire; a job that is not there is not_found', async () => {
    const job = jobs.create({
      name: 'by hand',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({ type: 'patch.jobs.run.request', requestId: 'r1', op: 'run', jobId: job.id });
    await link.emit({
      type: 'patch.jobs.run.request',
      requestId: 'r2',
      op: 'run',
      jobId: 'j_nope',
    });
    await link.emit({ type: 'patch.jobs.run.request', requestId: 'r3', op: 'run' });
    await settle();
    expect(findResponse(link, 'r1').result).toEqual({ status: 'sent', fireId: 'f1' });
    expect(dispatched).toEqual([{ id: job.id, trigger: 'manual' }]);
    expect(findResponse(link, 'r2').error?.code).toBe('not_found');
    expect(findResponse(link, 'r3').error?.code).toBe('invalid_input');
  });

  it('op=testGate answers when the check does, and does not hold up the frames behind it', async () => {
    const gate = { hostId: 'd1', folder: '/x', command: 'true' };
    await link.emit({
      type: 'patch.jobs.run.request',
      requestId: 'r-t',
      op: 'testGate',
      body: { gate },
    });
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-l', op: 'list' });
    expect(findResponse(link, 'r-l').ok).toBe(true);
    expect(() => findResponse(link, 'r-t')).toThrow();
    const answer = { result: 'skip', reason: 'nothing new', exitCode: 1, stdout: '' } as const;
    answerCheck?.(answer);
    await settle();
    expect(findResponse(link, 'r-t').result).toEqual(answer);
  });

  it('does nothing for a host too old to say whether its person or an agent asks', async () => {
    const trigger = { type: 'cron', expression: '0 9 * * *' } as const;
    const action = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' } as const;
    const job = jobs.create({ name: 'mine', trigger, action });
    link.protocol = SENSITIVE_ACTIONS_PROTOCOL - 1;
    const body = { name: 'new', trigger, action };
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-c', op: 'create', body });
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-d', op: 'delete', jobId: job.id });
    await link.emit({ type: 'patch.jobs.run.request', requestId: 'r-r', op: 'run', jobId: job.id });
    for (const id of ['r-c', 'r-d', 'r-r']) {
      expect(findResponse(link, id).error?.message).toMatch(/Update Patch on it/);
    }
    expect(jobs.list().map((j) => j.name)).toEqual(['mine']);
    expect(dispatched).toEqual([]);
  });

  it('writes no command for a host too old to say which chat wrote it, and does the rest it asks', async () => {
    const trigger = { type: 'cron', expression: '0 9 * * *' } as const;
    const action = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' } as const;
    const script = { type: 'script', hostId: 'd1', folder: '/x', command: 'true' };
    const gate = { hostId: 'd1', folder: '/x', command: 'true' };
    const job = jobs.create({ name: 'mine', trigger, action });
    link.protocol = COMMAND_CHAT_PROTOCOL - 1;
    const ask = (requestId: string, op: 'create' | 'patch', body: object) =>
      link.emit({
        type: 'patch.jobs.request',
        requestId,
        op,
        body,
        ...(op === 'patch' ? { jobId: job.id } : {}),
      });
    await ask('r-s', 'create', { name: 'script', trigger, action: script });
    await ask('r-g', 'create', { name: 'gated', trigger, action, gate });
    await ask('r-ps', 'patch', { action: script });
    await ask('r-pg', 'patch', { gate });
    await link.emit({
      type: 'patch.jobs.run.request',
      requestId: 'r-t',
      op: 'testGate',
      body: { gate },
    });
    for (const id of ['r-s', 'r-g', 'r-ps', 'r-pg', 'r-t']) {
      expect(findResponse(link, id).error?.message, id).toMatch(/Update Patch on it/);
    }
    expect(jobs.get(job.id)).toEqual(job);
    await ask('r-n', 'create', { name: 'no command', trigger, action });
    await ask('r-u', 'patch', { gate: null });
    for (const id of ['r-n', 'r-u']) expect(findResponse(link, id).ok, id).toBe(true);
  });

  it('op=testGate refuses a body that is not a check', async () => {
    await link.emit({ type: 'patch.jobs.run.request', requestId: 'r-b', op: 'testGate', body: {} });
    await settle();
    expect(findResponse(link, 'r-b').error?.code).toBe('invalid_input');
  });

  afterEach(async () => {
    unsub();
    await jobs.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('ignores non-"patch.jobs.request" events entirely (no response sent)', async () => {
    await link.emit({ type: 'host.restarting', hostId: 'd1', reason: 'restart' });
    expect(link.sent).toHaveLength(0);
  });

  it('unsub() detaches the handler — no further responses after calling it', async () => {
    unsub();
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-detached', op: 'list' });
    expect(link.sent).toHaveLength(0);
  });

  it('op=list returns every job', async () => {
    const job = jobs.create({
      name: 'listed',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-list', op: 'list' });
    const resp = findResponse(link, 'r-list');
    expect(resp.ok).toBe(true);
    expect((resp.result as Array<{ id: string }>).map((j) => j.id)).toEqual([job.id]);
  });

  it('op=get with no jobId -> invalid_input', async () => {
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-get-missing', op: 'get' });
    const resp = findResponse(link, 'r-get-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toMatch(/missing jobId/);
  });

  it('op=get with an unknown jobId -> ok:true, result:null', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-get-unknown',
      op: 'get',
      jobId: 'j_01ARZ3NDEKTSV4RRFFQ69G5FAV',
    });
    const resp = findResponse(link, 'r-get-unknown');
    expect(resp.ok).toBe(true);
    expect(resp.result).toBeNull();
  });

  it('op=get with a known jobId -> the job', async () => {
    const job = jobs.create({
      name: 'gettable',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-get-known',
      op: 'get',
      jobId: job.id,
    });
    const resp = findResponse(link, 'r-get-known');
    expect(resp.ok).toBe(true);
    expect((resp.result as { id: string }).id).toBe(job.id);
  });

  it('op=create with a malformed body -> invalid_input, nothing persisted', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-create-bad',
      op: 'create',
      body: { name: '' },
    });
    const resp = findResponse(link, 'r-create-bad');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(jobs.list()).toHaveLength(0);
  });

  it('op=create with a valid body -> ok, persisted', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-create-ok',
      op: 'create',
      body: {
        name: 'created-via-rpc',
        trigger: { type: 'cron', expression: '0 9 * * *' },
        action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
      },
    });
    const resp = findResponse(link, 'r-create-ok');
    expect(resp.ok).toBe(true);
    expect(jobs.list()).toHaveLength(1);
  });

  it('op=create cannot name an id, so it never answers with a job that is already there', async () => {
    const body = {
      name: 'theirs',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'a private prompt' },
    } as const;
    const { id } = jobs.create(body);
    for (const named of [id, 'j_free']) {
      await link.emit({
        type: 'patch.jobs.request',
        requestId: named,
        op: 'create',
        body: { ...body, id: named, name: 'mine' },
      });
      const resp = findResponse(link, named);
      expect(resp).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
      expect(JSON.stringify(resp)).not.toContain('private');
    }
    expect(jobs.list().map((j) => j.name)).toEqual(['theirs']);
  });

  it('op=create with an invalid cron expression ->invalid_input, nothing persisted', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-create-cron',
      op: 'create',
      body: {
        name: 'bad cron',
        trigger: { type: 'cron', expression: 'not a cron' },
        action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
      },
    });
    const resp = findResponse(link, 'r-create-cron');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toContain('invalid cron');
    expect(jobs.list()).toHaveLength(0);
  });

  it('op=create with an invalid JSONata filter -> invalid_input, nothing persisted', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-create-filter',
      op: 'create',
      body: {
        name: 'bad filter',
        trigger: { type: 'cron', expression: '0 9 * * *' },
        filter: 'payload.x = = bad',
        action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
      },
    });
    const resp = findResponse(link, 'r-create-filter');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toContain('invalid JSONata');
    expect(jobs.list()).toHaveLength(0);
  });

  it('op=patch with no jobId -> invalid_input', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-patch-missing',
      op: 'patch',
      body: {},
    });
    const resp = findResponse(link, 'r-patch-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toMatch(/missing jobId/);
  });

  it('op=patch with a malformed body -> invalid_input', async () => {
    const job = jobs.create({
      name: 'patch-target',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-patch-bad-body',
      op: 'patch',
      jobId: job.id,
      body: { trigger: { type: 'cron' } /* missing expression */ },
    });
    const resp = findResponse(link, 'r-patch-bad-body');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=patch with an unknown jobId -> not_found', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-patch-404',
      op: 'patch',
      jobId: 'j_01ARZ3NDEKTSV4RRFFQ69G5FAV',
      body: { name: 'x' },
    });
    const resp = findResponse(link, 'r-patch-404');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('not_found');
    expect(resp.error?.message).toMatch(/job not found/);
  });

  it('op=patch with a valid body on a known job -> ok, applied', async () => {
    const job = jobs.create({
      name: 'patch-target-2',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-patch-ok',
      op: 'patch',
      jobId: job.id,
      body: { name: 'renamed-via-rpc' },
    });
    const resp = findResponse(link, 'r-patch-ok');
    expect(resp.ok).toBe(true);
    expect((resp.result as { name: string }).name).toBe('renamed-via-rpc');
  });

  it('op=patch surfaces a JobValidationError (bad cron) as invalid_input, not internal', async () => {
    const job = jobs.create({
      name: 'patch-bad-cron',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-patch-bad-cron',
      op: 'patch',
      jobId: job.id,
      body: { trigger: { type: 'cron', expression: 'not a real cron' } },
    });
    const resp = findResponse(link, 'r-patch-bad-cron');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toMatch(/invalid cron/);
  });

  it('op=delete with no jobId -> invalid_input', async () => {
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-delete-missing', op: 'delete' });
    const resp = findResponse(link, 'r-delete-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=delete with an unknown jobId -> not_found', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-delete-404',
      op: 'delete',
      jobId: 'j_01ARZ3NDEKTSV4RRFFQ69G5FAV',
    });
    const resp = findResponse(link, 'r-delete-404');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('not_found');
  });

  it('op=delete on a known jobId -> ok:true, gone from the store', async () => {
    const job = jobs.create({
      name: 'delete-target',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-delete-ok',
      op: 'delete',
      jobId: job.id,
    });
    const resp = findResponse(link, 'r-delete-ok');
    expect(resp.ok).toBe(true);
    expect(resp.result).toBe(true);
    expect(jobs.get(job.id)).toBeNull();
  });

  it('op=enable with no jobId -> invalid_input', async () => {
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-enable-missing', op: 'enable' });
    const resp = findResponse(link, 'r-enable-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=enable with an unknown jobId -> not_found', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-enable-404',
      op: 'enable',
      jobId: 'j_01ARZ3NDEKTSV4RRFFQ69G5FAV',
    });
    const resp = findResponse(link, 'r-enable-404');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('not_found');
  });

  it('op=enable on a known jobId -> ok, enabled:true', async () => {
    const job = jobs.create({
      name: 'enable-target',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      enabled: false,
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-enable-ok',
      op: 'enable',
      jobId: job.id,
    });
    const resp = findResponse(link, 'r-enable-ok');
    expect(resp.ok).toBe(true);
    expect((resp.result as { enabled: boolean }).enabled).toBe(true);
  });

  it('op=disable with no jobId -> invalid_input', async () => {
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-disable-missing', op: 'disable' });
    const resp = findResponse(link, 'r-disable-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=disable with an unknown jobId -> not_found', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-disable-404',
      op: 'disable',
      jobId: 'j_01ARZ3NDEKTSV4RRFFQ69G5FAV',
    });
    const resp = findResponse(link, 'r-disable-404');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('not_found');
  });

  it('op=disable on a known jobId -> ok, enabled:false', async () => {
    const job = jobs.create({
      name: 'disable-target',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-disable-ok',
      op: 'disable',
      jobId: job.id,
    });
    const resp = findResponse(link, 'r-disable-ok');
    expect(resp.ok).toBe(true);
    expect((resp.result as { enabled: boolean }).enabled).toBe(false);
  });

  it('op=runs with no jobId -> invalid_input', async () => {
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-runs-missing', op: 'runs' });
    const resp = findResponse(link, 'r-runs-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toMatch(/invalid jobId/);
  });

  it('op=runs with a malformed jobId (fails JOB_ID_REGEX) -> invalid_input', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-runs-bad-id',
      op: 'runs',
      jobId: '../traversal',
    });
    const resp = findResponse(link, 'r-runs-bad-id');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=runs with a valid jobId -> the run log entries, honoring a custom limit', async () => {
    const job = jobs.create({
      name: 'runs-target',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    logs.appendRun({ ts: 1, jobId: job.id, status: 'ok', trigger: 'cron' });
    logs.appendRun({ ts: 2, jobId: job.id, status: 'ok', trigger: 'cron' });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-runs-ok',
      op: 'runs',
      jobId: job.id,
      limit: 1,
    });
    const resp = findResponse(link, 'r-runs-ok');
    expect(resp.ok).toBe(true);
    expect(resp.result).toHaveLength(1);
  });

  it('op=runs without a limit defaults to 50', async () => {
    const job = jobs.create({
      name: 'runs-default-limit',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    logs.appendRun({ ts: 1, jobId: job.id, status: 'ok', trigger: 'cron' });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-runs-default',
      op: 'runs',
      jobId: job.id,
    });
    const resp = findResponse(link, 'r-runs-default');
    expect(resp.ok).toBe(true);
    expect(resp.result).toHaveLength(1);
  });

  it('op=webhooks with no jobId -> invalid_input', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-webhooks-missing',
      op: 'webhooks',
    });
    const resp = findResponse(link, 'r-webhooks-missing');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=webhooks with a malformed jobId -> invalid_input', async () => {
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-webhooks-bad-id',
      op: 'webhooks',
      jobId: '../traversal',
    });
    const resp = findResponse(link, 'r-webhooks-bad-id');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
  });

  it('op=webhooks with a valid jobId -> the webhook log entries, honoring a custom limit', async () => {
    const job = jobs.create({
      name: 'webhooks-target',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    logs.appendWebhook({
      ts: 1,
      jobId: job.id,
      signature: 'ok',
      check: 'signature',
      filter: 'pass',
      status: 200,
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-webhooks-ok',
      op: 'webhooks',
      jobId: job.id,
      limit: 10,
    });
    const resp = findResponse(link, 'r-webhooks-ok');
    expect(resp.ok).toBe(true);
    expect(resp.result).toHaveLength(1);
  });

  it('op=webhooks without a limit defaults to 50', async () => {
    const job = jobs.create({
      name: 'webhooks-default-limit',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'x' },
    });
    logs.appendWebhook({
      ts: 1,
      jobId: job.id,
      signature: 'ok',
      check: 'signature',
      filter: 'pass',
      status: 200,
    });
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-webhooks-default',
      op: 'webhooks',
      jobId: job.id,
    });
    const resp = findResponse(link, 'r-webhooks-default');
    expect(resp.ok).toBe(true);
    expect(resp.result).toHaveLength(1);
  });

  it('an unknown op falls through the exhaustiveness switch to invalid_input', async () => {
    // Bypasses PatchJobsOp's type — simulates a future host sending an op
    // this server build doesn't know about yet (schema-side skew between
    // host and server versions).
    await link.emit({
      type: 'patch.jobs.request',
      requestId: 'r-unknown-op',
      op: 'time-travel',
    } as unknown as WireEvent);
    const resp = findResponse(link, 'r-unknown-op');
    expect(resp.ok).toBe(false);
    expect(resp.error?.code).toBe('invalid_input');
    expect(resp.error?.message).toMatch(/unknown op: time-travel/);
  });

  it('a non-JobValidationError thrown by the underlying JobsInterface is reported as an internal error', async () => {
    const throwingJobs: JobsInterface = {
      list: () => {
        throw new Error('boom: unexpected internal failure');
      },
      get: () => null,
      create: (body) => jobs.create(body),
      patch: (id, body) => jobs.patch(id, body),
      delete: (id) => jobs.delete(id),
      enable: (id) => jobs.enable(id),
      disable: (id) => jobs.disable(id),
      onChange: (h) => jobs.onChange(h),
    };
    // A dedicated link/bridge — reusing the shared `link` from beforeEach
    // would double-answer the same requestId (the real, non-throwing bridge
    // is still attached to it too).
    const throwingLink = new InProcessHostLink();
    const throwingUnsub = attachJobsRpcBridge({
      link: throwingLink,
      jobs: throwingJobs,
      logs,
      dispatcher,
      logger: silentLogger,
    });
    try {
      await throwingLink.emit({ type: 'patch.jobs.request', requestId: 'r-internal', op: 'list' });
      const resp = findResponse(throwingLink, 'r-internal');
      expect(resp.ok).toBe(false);
      expect(resp.error?.code).toBe('internal');
      expect(resp.error?.message).toMatch(/boom: unexpected internal failure/);
    } finally {
      throwingUnsub();
    }
  });

  // TA3-14a. `patch.jobs.response` carries neither `hostId` nor `chatId`, so
  // the routing `send()` fell through to `routeOf()`'s last resort — the
  // account's HOME host. Every request originating anywhere else was
  // answered to the wrong host and hung until the caller's 10s timeout. The
  // reply must be addressed to the requester.
  it('replies to the REQUESTING host, not the account default host', async () => {
    // The link's own (home) host is `d1`; the request comes from `d2`.
    expect(link.hostId()).toBe('d1');
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-from-d2', op: 'list' }, 'd2');
    const reply = link.sent.find(
      (s) => s.event.type === 'patch.jobs.response' && s.event.requestId === 'r-from-d2',
    );
    expect(reply?.hostId).toBe('d2');
  });

  it('replies to each requester independently when two hosts ask at once', async () => {
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-a', op: 'list' }, 'host-a');
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-b', op: 'list' }, 'host-b');
    const byId = (id: string) =>
      link.sent.find((s) => s.event.type === 'patch.jobs.response' && s.event.requestId === id);
    expect(byId('r-a')?.hostId).toBe('host-a');
    expect(byId('r-b')?.hostId).toBe('host-b');
  });

  describe('a host changes a job on any host as on its own', () => {
    const trigger = { type: 'cron', expression: '0 9 * * *' } as const;
    const spawnOn = (hostId: string) =>
      ({ type: 'spawn', hostId, folder: '/x', prompt: 'x' }) as const;
    let n = 0;
    const ask = async (req: { op: string; jobId?: string; body?: unknown }, from = 'd1') => {
      const requestId = `r-bound-${++n}`;
      await link.emit({ type: 'patch.jobs.request', requestId, ...req } as WireEvent, from);
      return findResponse(link, requestId);
    };

    it.each([
      ['an action on another host', { action: spawnOn('d2') }],
      ['a message to a chat', { action: { type: 'message', chatId: 'c-on-d2', prompt: 'x' } }],
      [
        'a gate on another host',
        { action: spawnOn('d1'), gate: { hostId: 'd2', folder: '/x', command: 'true' } },
      ],
    ])('create takes %s', async (_what, parts) => {
      const resp = await ask({ op: 'create', body: { name: 'job', trigger, ...parts } });
      expect(resp.ok).toBe(true);
      expect(jobs.list()).toHaveLength(1);
    });

    it.each([
      ['patch', { name: 'renamed' }],
      ['delete', undefined],
      ['enable', undefined],
      ['disable', undefined],
    ])("%s takes another host's job", async (op, body) => {
      const job = jobs.create({ name: 'theirs', trigger, action: spawnOn('d2') });
      const resp = await ask({ op, jobId: job.id, ...(body ? { body } : {}) });
      expect(resp.ok).toBe(true);
    });

    it('patch moves a job to another host', async () => {
      const job = jobs.create({ name: 'mine', trigger, action: spawnOn('d1') });
      const resp = await ask({ op: 'patch', jobId: job.id, body: { action: spawnOn('d2') } });
      expect(resp.ok).toBe(true);
      expect(jobs.get(job.id)?.action).toMatchObject({ hostId: 'd2' });
    });

    it("any host lists and reads another host's job", async () => {
      const job = jobs.create({ name: 'theirs', trigger, action: spawnOn('d2') });
      expect((await ask({ op: 'list' })).result).toHaveLength(1);
      expect((await ask({ op: 'get', jobId: job.id })).result).toMatchObject({ id: job.id });
    });
  });

  it('drops a request with no originating host — a reply could not be routed', async () => {
    link.setHostId(null);
    await link.emit({ type: 'patch.jobs.request', requestId: 'r-orphan', op: 'list' }, undefined);
    expect(
      link.sent.filter(
        (s) => s.event.type === 'patch.jobs.response' && s.event.requestId === 'r-orphan',
      ),
    ).toHaveLength(0);
  });
});
