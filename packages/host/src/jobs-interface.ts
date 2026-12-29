// Host-side jobs interface re-export + bridge.
//
// Group 10 BLOCKER B.8: the canonical schema lives in `@patch/wire/jobs`
// and the SERVER is the canonical owner of `/data/jobs/*.json`. The
// host's `patch jobs …` commands must NOT mutate a local in-memory
// store — they must round-trip to the server.
//
// `RemoteJobsStore` implements `AsyncJobsInterface` by sending
// `patch.jobs.request` events upstream over the host-link and awaiting
// a `patch.jobs.response`. NO FALLBACK: if the link is offline the call
// rejects with a typed error so the MCP tool surfaces a clear failure to
// the calling agent.
//
// `MemoryJobsStore` is retained as a test helper (cross-chat-tools tests
// and jobs-interface.test.ts use it). It is NOT used in production paths.

import {
  GATE_DEFAULT_TIMEOUT_MS,
  JobCreateBody as JobCreateBodySchema,
  JobPatchBody as JobPatchBodySchema,
  type AsyncJobsInterface,
  type Job,
  type JobCreateBody,
  type JobGateTestBody,
  type JobGateTestResult,
  type JobManualRun,
  type JobPatchBody,
} from '@patch/wire/jobs';
import { PatchJobsResponseEvent, type PatchJobsOp, type WireEvent } from '@patch/wire';
import type { LinkPort } from './linkPort.js';
import { PendingRequests } from './pendingRequests.js';

export {
  CronTrigger,
  WebhookTrigger,
  JobTrigger,
  SpawnAction,
  MessageAction,
  JobAction,
  Job as JobSchema,
  JobCreateBody as JobCreateBodySchema,
  JobPatchBody as JobPatchBodySchema,
} from '@patch/wire/jobs';

export type {
  Job,
  JobCreateBody,
  JobPatchBody,
  JobsInterface,
  AsyncJobsInterface,
} from '@patch/wire/jobs';

// Back-compat aliases — earlier code imported these names.
export const JobCreate = JobCreateBodySchema;
export const JobUpdate = JobPatchBodySchema;
export type JobCreate = JobCreateBody;
export type JobUpdate = JobPatchBody;

/** The jobs a host reaches, with the run and webhook history every host store answers. */
export type JobsStore = AsyncJobsInterface &
  Required<Pick<AsyncJobsInterface, 'runs' | 'webhooks'>> & {
    /** Fire a job's action once, now. */
    run(id: string): Promise<JobManualRun>;
    /** Run a check once, recording nothing. */
    testGate(asked: JobGateTestBody): Promise<JobGateTestResult>;
  };

/** How long past a check's own time limit its test may take to be answered; the server allows 20s of it. */
const GATE_TEST_SLACK_MS = 30_000;

export class JobNotFoundError extends Error {
  constructor(jobId: string) {
    super(`job not found: ${jobId}`);
    this.name = 'JobNotFoundError';
  }
}

export class JobsLinkOfflineError extends Error {
  constructor() {
    super('jobs: host-link is offline; refusing to buffer mutation (NO FALLBACK)');
    this.name = 'JobsLinkOfflineError';
  }
}

export class JobsInvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobsInvalidInputError';
  }
}

// ---------------------------------------------------------------------------
// RemoteJobsStore — production host implementation.

export interface RemoteJobsStoreOptions extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  /** Per-request timeout. Tests shorten. Default 10_000ms. */
  requestTimeoutMs?: number;
  /** Test hook: deterministic requestId. */
  idGen?: () => string;
}

export class RemoteJobsStore implements JobsStore {
  private readonly pending: PendingRequests;

  constructor(opts: RemoteJobsStoreOptions) {
    this.pending = new PendingRequests({
      emit: opts.emit,
      isLinkOnline: opts.isLinkOnline,
      timeoutMs: opts.requestTimeoutMs ?? 10_000,
      idGen: opts.idGen,
    });
  }

  /**
   * Feed a `patch.jobs.response` from the upstream WS into the matching
   * pending request. Host's `handleServerEvent` routes responses here.
   */
  handleResponse(event: WireEvent): boolean {
    if (event.type !== 'patch.jobs.response') return false;
    const parsed = PatchJobsResponseEvent.safeParse(event);
    if (!parsed.success) return false;
    return this.pending.settle(parsed.data.requestId, () => {
      if (parsed.data.ok) return parsed.data.result;
      const err = new Error(parsed.data.error?.message ?? 'jobs response error') as Error & {
        code?: string;
      };
      const code = parsed.data.error?.code;
      err.code = code;
      err.name =
        code === 'not_found'
          ? 'JobNotFoundError'
          : code === 'invalid_input'
            ? 'JobInvalidInputError'
            : 'JobsResponseError';
      throw err;
    });
  }

  private call<T>(
    op: PatchJobsOp,
    payload: { jobId?: string; body?: unknown; limit?: number },
  ): Promise<T> {
    return this.request<T>(op, (requestId) => ({
      type: 'patch.jobs.request',
      requestId,
      op,
      ...(payload.jobId !== undefined ? { jobId: payload.jobId } : {}),
      ...(payload.body !== undefined ? { body: payload.body } : {}),
      ...(payload.limit !== undefined ? { limit: payload.limit } : {}),
    }));
  }

  private request<T>(
    op: string,
    frame: (requestId: string) => WireEvent,
    timeoutMs?: number,
  ): Promise<T> {
    return this.pending.send<T>(
      frame,
      {
        offline: () => new JobsLinkOfflineError(),
        timeout: (ms) => new Error(`jobs: ${op} timed out after ${ms}ms`),
      },
      timeoutMs,
    );
  }

  list(): Promise<Job[]> {
    return this.call<Job[]>('list', {});
  }
  get(id: string): Promise<Job | null> {
    return this.call<Job | null>('get', { jobId: id });
  }
  create(body: JobCreateBody): Promise<Job> {
    return this.call<Job>('create', { body });
  }
  patch(id: string, body: JobPatchBody): Promise<Job> {
    return this.call<Job>('patch', { jobId: id, body });
  }
  delete(id: string): Promise<boolean> {
    return this.call<boolean>('delete', { jobId: id });
  }
  enable(id: string): Promise<Job> {
    return this.call<Job>('enable', { jobId: id });
  }
  disable(id: string): Promise<Job> {
    return this.call<Job>('disable', { jobId: id });
  }
  runs(id: string, limit?: number): Promise<unknown[]> {
    return this.call<unknown[]>('runs', { jobId: id, ...(limit !== undefined ? { limit } : {}) });
  }
  webhooks(id: string, limit?: number): Promise<unknown[]> {
    return this.call<unknown[]>('webhooks', {
      jobId: id,
      ...(limit !== undefined ? { limit } : {}),
    });
  }
  run(id: string): Promise<JobManualRun> {
    return this.request<JobManualRun>('run', (requestId) => ({
      type: 'patch.jobs.run.request',
      requestId,
      op: 'run',
      jobId: id,
    }));
  }
  testGate(asked: JobGateTestBody): Promise<JobGateTestResult> {
    return this.request<JobGateTestResult>(
      'testGate',
      (requestId) => ({
        type: 'patch.jobs.run.request',
        requestId,
        op: 'testGate',
        body: asked,
      }),
      (asked.gate.timeoutMs ?? GATE_DEFAULT_TIMEOUT_MS) + GATE_TEST_SLACK_MS,
    );
  }
}

// ---------------------------------------------------------------------------
// MemoryJobsStore — TEST-ONLY in-memory store. Production paths use
// `RemoteJobsStore` so jobs are persisted on the server. This stays so
// the host's MCP-tool tests can exercise the UDS surface without spinning
// up a server.

/** A webhook sent with its own settings is on an address of its own (the in-memory store keeps no address settings). */
function storedTrigger(jobId: string, t: JobCreateBody['trigger']): Job['trigger'] {
  if (t.type !== 'webhook' || 'address' in t) return t as Job['trigger'];
  return { type: 'webhook', address: jobId, ...(t.path !== undefined ? { path: t.path } : {}) };
}

export class MemoryJobsStore implements JobsStore {
  private readonly jobs = new Map<string, Job>();
  private readonly idGen: () => string;
  private readonly now: () => number;

  constructor(opts: { idGen?: () => string; now?: () => number } = {}) {
    let counter = 0;
    this.idGen = opts.idGen ?? ((): string => `j_${'0'.repeat(25)}${counter++ % 10}`);
    this.now = opts.now ?? ((): number => Date.now());
  }

  list(): Job[] {
    return Array.from(this.jobs.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): Job | null {
    return this.jobs.get(id) ?? null;
  }

  create(body: JobCreateBody): Job {
    const id = this.idGen();
    const t = this.now();
    const job: Job = {
      id,
      name: body.name,
      trigger: storedTrigger(id, body.trigger),
      action: body.action,
      filter: body.filter ?? null,
      enabled: body.enabled ?? true,
      ...(body.group !== undefined ? { group: body.group } : {}),
      ...(body.disabledTools !== undefined ? { disabledTools: body.disabledTools } : {}),
      ...(body.commandChatId !== undefined ? { commandChatId: body.commandChatId } : {}),
      ...(body.ownerChatId !== undefined ? { ownerChatId: body.ownerChatId } : {}),
      ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}),
      createdAt: t,
      updatedAt: t,
    };
    this.jobs.set(id, job);
    return job;
  }

  patch(id: string, body: JobPatchBody): Job {
    const cur = this.jobs.get(id);
    if (!cur) throw new JobNotFoundError(id);
    const next: Job = {
      ...cur,
      ...(body.trigger !== undefined ? { trigger: storedTrigger(id, body.trigger) } : {}),
      ...(body.action !== undefined ? { action: body.action } : {}),
      ...(body.filter !== undefined ? { filter: body.filter } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.archived !== undefined ? { archived: body.archived } : {}),
      ...(body.group !== undefined ? { group: body.group } : {}),
      ...(body.disabledTools !== undefined ? { disabledTools: body.disabledTools } : {}),
      updatedAt: this.now(),
    };
    this.jobs.set(id, next);
    return next;
  }

  delete(id: string): boolean {
    return this.jobs.delete(id);
  }

  enable(id: string): Job {
    return this.patch(id, { enabled: true });
  }

  disable(id: string): Job {
    return this.patch(id, { enabled: false });
  }

  /** Run and webhook history is kept by the server's store; this one keeps none. */
  runs(): unknown[] {
    return [];
  }
  webhooks(): unknown[] {
    return [];
  }

  /** The jobs fired and the checks tried, for a test to read: this store runs neither. */
  readonly ran: string[] = [];
  readonly tested: JobGateTestBody[] = [];
  async run(id: string): Promise<JobManualRun> {
    if (!this.jobs.has(id)) throw new JobNotFoundError(id);
    this.ran.push(id);
    return { status: 'sent', fireId: `f_${this.ran.length}` };
  }
  async testGate(asked: JobGateTestBody): Promise<JobGateTestResult> {
    this.tested.push(asked);
    return { result: 'run', exitCode: 0, stdout: '' };
  }
}
