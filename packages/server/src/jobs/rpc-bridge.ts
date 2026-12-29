// Server-side host-link bridge for `patch.jobs.request` events.
//
// Group 10 BLOCKER B.8: the host's `patch jobs …` commands
// that hit the host UDS, which in turn calls `RemoteJobsStore` — that
// store sends `patch.jobs.request` upstream. This bridge:
//
//   1. Listens for inbound `patch.jobs.request` on the host-link.
//   2. Maps the op onto the server's persistent JobsInterface (JobStore).
//   3. Emits `patch.jobs.response` back via hostLink.send.
//
// Any host lists, reads, creates and changes every job of the account, on
// whichever host it runs (spec/10 § Callers).
//
// NO FALLBACK: zod-schema rejections produce `invalid_input`; missing jobs
// produce `not_found`; everything else is `internal` (logged with stack).

import type { Logger } from 'pino';
import { SENSITIVE_ACTIONS_PROTOCOL, type WireEvent } from '@patch/wire';
import {
  JOB_ID_REGEX,
  JobCreateBody,
  JobGateTestBody,
  JobPatchBody,
  type Job,
  type JobManualRun,
} from '@patch/wire/jobs';
import type { HostLink } from '../host-link.js';
import type { JobDispatcher } from './dispatcher.js';
import type { JobLogs } from './logs.js';
import { JobValidationError } from './validate.js';
import type { JobsInterface } from './types.js';

const BRIDGE_SURFACE_ID = 'jobs-rpc-bridge';

type ReplyError = NonNullable<Extract<WireEvent, { type: 'patch.jobs.response' }>['error']>;

export interface AttachOptions {
  link: HostLink;
  jobs: JobsInterface;
  logs: JobLogs;
  dispatcher: Pick<JobDispatcher, 'dispatch' | 'testGate'>;
  logger: Logger;
}

export function attachJobsRpcBridge(opts: AttachOptions): () => void {
  const { link, logger } = opts;
  const unsub = link.onEvent((event, fromHostId) => {
    if (event.type !== 'patch.jobs.request' && event.type !== 'patch.jobs.run.request') return;
    // `patch.jobs.response` names neither a host nor a chat, so the reply is
    // addressed to the host that asked.
    if (fromHostId === null) {
      logger.error(
        { requestId: event.requestId, op: event.op },
        'jobs-rpc-bridge: request with no originating host; dropping (cannot route a reply)',
      );
      return;
    }
    const handled = handle(event, opts, fromHostId);
    // A check's answer can come back over this same link, so waiting for one must not hold up the
    // frames behind the question. `handle` answers its own failures.
    return event.type === 'patch.jobs.run.request' ? undefined : handled;
  });
  return unsub;
}

/** A script or a gate runs a command with no turn to clamp, so a restricted turn may not write one. */
const RUNS_A_COMMAND =
  'a restricted chat cannot create or change a job that runs a command (a script or a gate); ask a person to do it';

/** An id is a device's, to send a create again: one in use is answered with its job, which a chat may have to ask to read. */
const HostJobCreateBody = JobCreateBody.omit({ id: true });

function runsCommand(...parts: Array<{ action?: Job['action']; gate?: Job['gate'] | null }>) {
  const job = Object.assign({}, ...parts) as { action?: Job['action']; gate?: unknown };
  return job.action?.type === 'script' || (job.gate !== undefined && job.gate !== null);
}

async function handle(
  event: Extract<WireEvent, { type: 'patch.jobs.request' | 'patch.jobs.run.request' }>,
  { jobs, logs, dispatcher, link, logger }: AttachOptions,
  fromHostId: string,
): Promise<void> {
  const send = (response: Omit<Extract<WireEvent, { type: 'patch.jobs.response' }>, 'type'>) =>
    void link.sendTo(fromHostId, BRIDGE_SURFACE_ID, { type: 'patch.jobs.response', ...response });
  const reply = (result: unknown): void => send({ requestId: event.requestId, ok: true, result });
  const refuse = (code: ReplyError['code'], message: string): void =>
    send({ requestId: event.requestId, ok: false, error: { code, message } });

  // A host that can ask a person about it has. An older one only says that the chat is restricted.
  const refusesCommand = (link.protocolOf(fromHostId) ?? 0) < SENSITIVE_ACTIONS_PROTOCOL;
  const changeStored = async (run: (jobId: string) => unknown) => {
    if (!event.jobId) return refuse('invalid_input', 'missing jobId');
    const jobId = event.jobId;
    if (!(await jobs.get(jobId))) return refuse('not_found', `job not found: ${jobId}`);
    reply(await run(jobId));
  };

  const runNow = async (asked: Extract<WireEvent, { type: 'patch.jobs.run.request' }>) => {
    switch (asked.op) {
      case 'run': {
        if (!asked.jobId) return refuse('invalid_input', 'missing jobId');
        const job = await jobs.get(asked.jobId);
        if (!job) return refuse('not_found', `job not found: ${asked.jobId}`);
        // The payload a scheduled fire carries, as REST's Run now sends (spec/08 § Manual run).
        const payload = { payload: { firedAt: new Date().toISOString() } };
        const { status, id } = await dispatcher.dispatch(job, payload, 'manual');
        return reply({ status, fireId: id } satisfies JobManualRun);
      }
      case 'testGate': {
        const parsed = JobGateTestBody.safeParse(asked.body);
        if (!parsed.success) return refuse('invalid_input', parsed.error.message);
        return reply(await dispatcher.testGate(parsed.data.gate));
      }
      default:
        return refuse('invalid_input', `unknown op: ${asked.op}`);
    }
  };

  try {
    if (event.type === 'patch.jobs.run.request') return await runNow(event);
    switch (event.op) {
      case 'list':
        return reply(await jobs.list());
      case 'get':
        if (!event.jobId) return refuse('invalid_input', 'missing jobId');
        return reply(await jobs.get(event.jobId));
      case 'create': {
        const parsed = HostJobCreateBody.safeParse(event.body);
        if (!parsed.success) return refuse('invalid_input', parsed.error.message);
        if (refusesCommand && parsed.data.restricted && runsCommand(parsed.data)) {
          return refuse('invalid_input', RUNS_A_COMMAND);
        }
        return reply(await jobs.create(parsed.data));
      }
      case 'patch': {
        if (!event.jobId) return refuse('invalid_input', 'missing jobId');
        const parsed = JobPatchBody.safeParse(event.body);
        if (!parsed.success) return refuse('invalid_input', parsed.error.message);
        const stored = refusesCommand && parsed.data.restricted && (await jobs.get(event.jobId));
        if (stored && runsCommand(stored, parsed.data)) {
          return refuse('invalid_input', RUNS_A_COMMAND);
        }
        return await changeStored((id) => jobs.patch(id, parsed.data));
      }
      case 'delete':
        return await changeStored((id) => jobs.delete(id));
      case 'enable':
        return await changeStored((id) => jobs.enable(id));
      case 'disable':
        return await changeStored((id) => jobs.disable(id));
      case 'runs':
        if (!event.jobId || !JOB_ID_REGEX.test(event.jobId)) {
          return refuse('invalid_input', 'invalid jobId');
        }
        return reply(logs.readRuns(event.jobId, event.limit ?? 50));
      case 'webhooks':
        if (!event.jobId || !JOB_ID_REGEX.test(event.jobId)) {
          return refuse('invalid_input', 'invalid jobId');
        }
        return reply(logs.readWebhooks(event.jobId, event.limit ?? 50));
      default: {
        const unknown: never = event;
        refuse('invalid_input', `unknown op: ${(unknown as { op: string }).op}`);
      }
    }
  } catch (err) {
    // A bad cron or JSONata is the caller's mistake, as REST's 400 says.
    if (err instanceof JobValidationError) return refuse('invalid_input', err.message);
    logger.error(
      { err: (err as Error).message, op: event.op, requestId: event.requestId },
      'jobs-rpc-bridge: handler threw',
    );
    refuse('internal', (err as Error).message);
  }
}
