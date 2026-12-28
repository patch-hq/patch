// Server-side host-link bridge for `patch.jobs.request` events.
//
// Group 10 BLOCKER B.8: the host's MCP child invokes `patch_job_*` tools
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
import { JOB_ID_REGEX, JobCreateBody, JobPatchBody, type Job } from '@patch/wire/jobs';
import type { HostLink } from '../host-link.js';
import type { JobLogs } from './logs.js';
import { JobValidationError } from './validate.js';
import type { JobsInterface } from './types.js';

const BRIDGE_SURFACE_ID = 'jobs-rpc-bridge';

type ReplyError = NonNullable<Extract<WireEvent, { type: 'patch.jobs.response' }>['error']>;

export interface AttachOptions {
  link: HostLink;
  jobs: JobsInterface;
  logs: JobLogs;
  logger: Logger;
}

export function attachJobsRpcBridge(opts: AttachOptions): () => void {
  const { link, logger } = opts;
  const unsub = link.onEvent((event, fromHostId) => {
    if (event.type !== 'patch.jobs.request') return;
    // `patch.jobs.response` names neither a host nor a chat, so the reply is
    // addressed to the host that asked.
    if (fromHostId === null) {
      logger.error(
        { requestId: event.requestId, op: event.op },
        'jobs-rpc-bridge: request with no originating host; dropping (cannot route a reply)',
      );
      return;
    }
    return handle(event, opts, fromHostId);
  });
  return unsub;
}

/** A script or a gate runs a command with no turn to clamp, so a restricted turn may not write one. */
const RUNS_A_COMMAND =
  'a restricted chat cannot create or change a job that runs a command (a script or a gate); ask a person to do it';

function runsCommand(...parts: Array<{ action?: Job['action']; gate?: Job['gate'] | null }>) {
  const job = Object.assign({}, ...parts) as { action?: Job['action']; gate?: unknown };
  return job.action?.type === 'script' || (job.gate !== undefined && job.gate !== null);
}

async function handle(
  event: Extract<WireEvent, { type: 'patch.jobs.request' }>,
  { jobs, logs, link, logger }: AttachOptions,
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

  try {
    switch (event.op) {
      case 'list':
        return reply(await jobs.list());
      case 'get':
        if (!event.jobId) return refuse('invalid_input', 'missing jobId');
        return reply(await jobs.get(event.jobId));
      case 'create': {
        const parsed = JobCreateBody.safeParse(event.body);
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
        const unknown: never = event.op;
        refuse('invalid_input', `unknown op: ${String(unknown)}`);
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
