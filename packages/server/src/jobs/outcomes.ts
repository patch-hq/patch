// Everything a job's run log says, and what a settled run sets off: the row for
// each fire, the late answer of a script, the one-off job that retires and the
// jobs that follow. A fire is not `ok` until its host says so, and one that never
// landed carries no chatId, since a dead "open chat" link is the silent failure
// the log exists to catch.

import type { Logger } from 'pino';
import type { JobExecResultEvent } from '@patch/wire';
import { parseScriptChatId } from '@patch/wire/jobs';
import { chatKey, type LiveFire } from './fire.js';
import { evaluateFilter, filterContext } from './filter.js';
import { digestPayload, type JobLogs, type RunLogEntry } from './logs.js';
import { jobFires, type Job, type JobAction, type JobsInterface } from './types.js';

export type RunTrigger = RunLogEntry['trigger'];

export type SettledRun =
  | { status: 'ok'; chatId: string }
  | { status: 'ok'; exitCode: number | null; output: string; chatId?: string }
  | {
      status: 'dispatch-error';
      error: string;
      exitCode?: number | null;
      output?: string;
      chatId?: string;
    };

export interface OutcomesOptions {
  logs: JobLogs;
  logger: Logger;
  nowMs: () => number;
  jobs: Pick<JobsInterface, 'expireOneOff' | 'get' | 'list' | 'onChange' | 'disable'> | undefined;
  dispatch: (job: Job, payload: unknown, trigger: RunTrigger) => Promise<unknown>;
  /** The fires holding a slot on this chat. */
  slotFires: (chatId: string) => LiveFire[];
  /** The job whose spawn made this chat. */
  chatJob: (chatId: string) => string | null;
}

/** Both streams of a command, tailed, for the row a person reads. */
export function execTail(event: JobExecResultEvent): string {
  return [event.stdout, event.stderr].filter((t) => t.length > 0).join('\n');
}

const scriptFailure = (event: JobExecResultEvent): string =>
  event.error ??
  `command exited ${event.exitCode === null ? 'without a code' : String(event.exitCode)}`;

const actionTypeOf = (f: LiveFire): JobAction['type'] =>
  f.delivery.kind === 'chat' ? f.delivery.actionType : 'script';

const fireIdOf = (f: LiveFire): object => (f.delivery.kind === 'exec' ? { fireId: f.id } : {});

const where = (hostId: string | null, folder: string | undefined): object => ({
  ...(hostId !== null ? { hostId } : {}),
  ...(folder !== undefined ? { folder } : {}),
});

export class Outcomes {
  /** The jobs that follow each job, kept from the job store's own changes. */
  private readonly followers = new Map<string, Set<string>>();
  private readonly following = new Map<string, string>();

  constructor(private readonly o: OutcomesOptions) {
    if (!o.jobs) return;
    for (const job of o.jobs.list()) this.follow(job);
    o.jobs.onChange((e) => (e.type === 'deleted' ? this.unfollow(e.id) : this.follow(e.job)));
  }

  private unfollow(id: string): void {
    const was = this.following.get(id);
    if (was === undefined) return;
    this.following.delete(id);
    this.followers.get(was)?.delete(id);
    if (this.followers.get(was)?.size === 0) this.followers.delete(was);
  }

  private follow(job: Job): void {
    this.unfollow(job.id);
    if (job.trigger.type !== 'follows') return;
    this.following.set(job.id, job.trigger.jobId);
    const set = this.followers.get(job.trigger.jobId) ?? new Set<string>();
    this.followers.set(job.trigger.jobId, set.add(job.id));
  }

  /** One fire's row. `extra` and `action` are what this kind of row adds. */
  private row(
    f: LiveFire,
    status: RunLogEntry['status'],
    extra: Partial<RunLogEntry> = {},
    action: Record<string, unknown> = {},
    lead: object = {},
  ): void {
    this.o.logs.appendRun({
      ts: f.createdAt,
      jobId: f.jobId,
      ...lead,
      status,
      trigger: f.trigger,
      payloadDigest: f.payloadDigest,
      ...extra,
      action: { type: actionTypeOf(f), ...action, ...where(f.delivery.hostId, f.delivery.folder) },
    } as RunLogEntry);
  }

  /** Writes the row for a fire the host has answered, then retires a one-off and fires the followers. */
  writeRun(f: LiveFire, outcome: SettledRun): void {
    const script = 'exitCode' in outcome;
    this.row(
      f,
      outcome.status,
      outcome.status === 'dispatch-error' ? { error: outcome.error } : {},
      {
        // A script opens no chat of the server's, so its chat is only the one the
        // command announced, which a failing fire can have done too.
        ...(outcome.chatId !== undefined ? { chatId: outcome.chatId } : {}),
        ...(script ? { exitCode: outcome.exitCode ?? null } : {}),
        ...(script && outcome.output !== undefined && outcome.output.length > 0
          ? { output: outcome.output }
          : {}),
        ...(!script && f.gateOutput !== undefined ? { output: f.gateOutput } : {}),
      },
      fireIdOf(f),
    );
    if (outcome.status === 'ok') this.expireIfOneOff(f.jobId);
    this.fireFollowers(f.jobId, outcome.status, outcome.chatId);
  }

  hostRefused(
    f: LiveFire,
    error: { code: string; message: string },
    fromHostId: string | null,
  ): void {
    const host = fromHostId ?? f.delivery.hostId ?? 'unknown';
    this.writeRun(f, {
      status: 'dispatch-error',
      error: `host ${host} refused the action: ${error.code}: ${error.message}`,
    });
    this.o.logger.error(
      { jobId: f.jobId, hostId: host, code: error.code, err: error.message },
      'jobs: host refused the dispatched action',
    );
  }

  /** The fire was waiting for its host and went to make room for newer ones. */
  dropped(f: LiveFire, cap: number): void {
    this.writeRun(f, {
      status: 'dispatch-error',
      error: `host ${f.delivery.hostId ?? 'unknown'} stayed away and more than ${cap} fires of this job were waiting for it, so this, the oldest, was dropped`,
    });
    this.o.logger.warn(
      { jobId: f.jobId, droppedFireId: f.id, cap },
      'jobs: pending buffer overflow, dropped oldest',
    );
  }

  unconfirmed(f: LiveFire, error: string): void {
    this.writeRun(f, { status: 'dispatch-error', error });
    this.o.logger.error(
      { jobId: f.jobId, hostId: f.delivery.hostId, chatId: chatKey(f) },
      'jobs: dispatch unconfirmed by host, recorded dispatch-error',
    );
  }

  /** A script's command finished, failed to start or was killed on its timeout. */
  scriptAnswered(f: LiveFire, event: JobExecResultEvent): void {
    const output = execTail(event);
    const announced = parseScriptChatId(event.stdout);
    const chat = announced === null ? {} : { chatId: announced };
    this.writeRun(
      f,
      event.ok
        ? { status: 'ok', exitCode: event.exitCode, output, ...chat }
        : {
            status: 'dispatch-error',
            error: scriptFailure(event),
            exitCode: event.exitCode,
            output,
            ...chat,
          },
    );
    if (!event.ok) {
      this.o.logger.error(
        { jobId: event.jobId, exitCode: event.exitCode, err: event.error },
        'jobs: script action failed',
      );
    }
  }

  /**
   * A result that arrived after its wait window, or after a restart lost the wait.
   * It is a row for the same fire (same `fireId` and fire time, `late`), which the
   * run log shows in place of the "no answer from host" row it supersedes.
   */
  lateScriptResult(event: JobExecResultEvent, f: LiveFire): void {
    const announced = parseScriptChatId(event.stdout);
    const output = execTail(event);
    const error = event.ok ? undefined : scriptFailure(event);
    this.row(
      f,
      event.ok ? 'ok' : 'dispatch-error',
      error !== undefined ? { error } : {},
      {
        ...(announced !== null ? { chatId: announced } : {}),
        exitCode: event.exitCode,
        ...(output.length > 0 ? { output } : {}),
      },
      { ...fireIdOf(f), late: true },
    );
    this.o.logger.warn(
      { jobId: f.jobId, fireId: f.id, ok: event.ok, err: error },
      'jobs: a script result arrived after its wait; recorded against its fire',
    );
    if (!event.ok) return;
    this.expireIfOneOff(f.jobId);
    // The unanswered row already fired the followers that take any outcome.
    this.fireFollowers(f.jobId, 'ok', announced ?? undefined, true);
  }

  waiting(status: 'queued' | 'buffered', f: LiveFire): void {
    this.row(f, status);
  }

  /** A fire parked outside its job's run window. */
  heldByWindow(job: Job, payload: unknown, trigger: RunTrigger, ts: number): void {
    this.o.logs.appendRun({
      ts,
      jobId: job.id,
      status: 'queued',
      trigger,
      payloadDigest: digestPayload(payload),
      action: {
        type: job.action.type,
        ...('hostId' in job.action && job.action.hostId ? { hostId: job.action.hostId } : {}),
      },
    });
  }

  /** A job's check could not be asked, or was never answered: the fire did not run, and the row says so. */
  gateUnasked(
    job: Job,
    gate: { hostId: string; folder: string },
    trigger: RunTrigger,
    payloadDigest: string,
    error: string,
  ): void {
    this.o.logs.appendRun({
      ts: this.o.nowMs(),
      jobId: job.id,
      status: 'gate-error',
      trigger,
      payloadDigest,
      error,
      action: { type: job.action.type, hostId: gate.hostId, folder: gate.folder },
    });
  }

  /** A fire the job's check did not get to decide, or whose job changed under it: skipped, with the reason. */
  gateSkipped(job: Job, trigger: RunTrigger, payload: unknown, reason: string): void {
    this.o.logs.appendRun({
      ts: this.o.nowMs(),
      jobId: job.id,
      status: 'gate-held',
      trigger,
      payloadDigest: digestPayload(payload),
      action: { type: job.action.type, output: reason },
    });
  }

  /** A job's check answered and did not let the fire through: a hold with its reason, or a fault. */
  gateStopped(
    job: Job,
    trigger: RunTrigger,
    payloadDigest: string,
    stop: { verdict: 'hold' | 'fault'; exitCode: number | null; output: string; error?: string },
  ): void {
    this.o.logs.appendRun({
      ts: this.o.nowMs(),
      jobId: job.id,
      status: stop.verdict === 'hold' ? 'gate-held' : 'gate-error',
      trigger,
      payloadDigest,
      ...(stop.error !== undefined ? { error: stop.error } : {}),
      action: {
        type: job.action.type,
        exitCode: stop.exitCode,
        ...(stop.output.length > 0 ? { output: stop.output } : {}),
        ...(job.gate !== undefined && job.gate !== null
          ? { hostId: job.gate.hostId, folder: job.gate.folder }
          : {}),
      },
    });
  }

  /** A fire that could not be made, or released, or read: said where the user looks, and logged. */
  failed(
    jobId: string,
    trigger: RunTrigger | undefined,
    error: string,
    payload?: unknown,
    actionType?: Job['action']['type'],
  ): void {
    this.o.logger.error({ jobId, err: error }, 'jobs: a fire failed before it was sent');
    this.o.logs.appendRun({
      ts: this.o.nowMs(),
      jobId,
      status: 'dispatch-error',
      ...(trigger !== undefined ? { trigger } : {}),
      ...(payload !== undefined ? { payloadDigest: digestPayload(payload) } : {}),
      error,
      ...(actionType !== undefined ? { action: { type: actionType } } : {}),
    });
  }

  slotTimedOut(f: LiveFire, boundMs: number, stopWaits: boolean): void {
    const chatId = chatKey(f);
    this.o.logs.appendRun({
      ts: this.o.nowMs(),
      jobId: f.jobId,
      status: 'slot-timeout',
      trigger: f.trigger,
      error: `chat ${chatId} held a concurrency slot for ${boundMs}ms without finishing — ${stopWaits ? 'the chat will be stopped when its host is back, and ' : 'the chat was stopped and '}the slot released so the job's queue could move`,
      action: { type: actionTypeOf(f), chatId, ...where(f.delivery.hostId, f.delivery.folder) },
    });
    this.o.logger.error(
      { jobId: f.jobId, chatId, slotTimeoutMs: boundMs },
      'jobs: concurrency slot held past the bound by a chat that never finished, released',
    );
  }

  /**
   * A chat a job spawned errored after its fire was recorded `ok`. Chats nobody's
   * job owns are ignored: the dispatcher only speaks for its own fires.
   */
  chatFailed(
    chatId: string,
    error: { code: string; message: string },
    fromHostId: string | null,
  ): void {
    const jobId = this.o.chatJob(chatId);
    const fires = this.o.slotFires(chatId);
    const owner = jobId === null ? undefined : this.o.jobs?.get(jobId);
    const rows =
      fires.length > 0
        ? fires.map((f) => ({
            jobId: f.jobId,
            trigger: f.trigger,
            type: actionTypeOf(f),
            hostId: f.delivery.hostId,
            folder: f.delivery.folder,
          }))
        : owner
          ? [
              {
                jobId: owner.id,
                trigger: undefined,
                type: owner.action.type,
                hostId: fromHostId,
                folder: undefined,
              },
            ]
          : [];
    for (const at of rows) {
      this.o.logs.appendRun({
        ts: this.o.nowMs(),
        jobId: at.jobId,
        status: 'chat-error',
        ...(at.trigger !== undefined ? { trigger: at.trigger } : {}),
        error: `chat ${chatId} failed: ${error.code}: ${error.message}`,
        action: { type: at.type, chatId, ...where(at.hostId, at.folder) },
      });
      this.o.logger.error(
        { jobId: at.jobId, chatId, hostId: fromHostId ?? at.hostId, code: error.code },
        'jobs: a chat this job spawned has errored',
      );
    }
  }

  /** Fires every enabled job whose `follows` trigger names `jobId` and accepts this outcome. */
  private fireFollowers(
    jobId: string,
    status: 'ok' | 'dispatch-error',
    chatId?: string,
    successOnly = false,
  ): void {
    for (const id of this.followers.get(jobId) ?? []) {
      const follower = this.o.jobs?.get(id);
      const t = follower?.trigger;
      if (!follower || t?.type !== 'follows' || !jobFires(follower)) continue;
      if (t.on !== 'any' && status !== 'ok') continue;
      if (successOnly && t.on === 'any') continue;
      const payload = filterContext(this.o.nowMs(), {
        followedJobId: jobId,
        status,
        ...(chatId !== undefined ? { chatId } : {}),
      });
      void this.fireFollower(follower, payload);
    }
  }

  /** A follower that fails to fire says so on its own run row and never costs the followed job its row. */
  private async fireFollower(
    follower: Job,
    payload: ReturnType<typeof filterContext>,
  ): Promise<void> {
    const base = {
      ts: this.o.nowMs(),
      jobId: follower.id,
      trigger: 'follows' as const,
      payloadDigest: digestPayload(payload),
    };
    try {
      if (!(await evaluateFilter(follower.filter, payload))) {
        this.o.logs.appendRun({ ...base, status: 'filter-rejected' });
        return;
      }
      await this.o.dispatch(follower, payload, 'follows');
    } catch (err) {
      const message = (err as Error).message;
      this.o.logger.error({ jobId: follower.id, err: message }, 'jobs: follower dispatch failed');
      this.o.logs.appendRun({
        ...base,
        status: follower.filter ? 'filter-error' : 'dispatch-error',
        error: message,
      });
    }
  }

  /**
   * Retires the job behind a fire that settled ok, if it is a one-off that has not
   * already retired. A store failure must not undo the row already written.
   */
  private expireIfOneOff(jobId: string): void {
    try {
      if (this.o.jobs?.expireOneOff(jobId, this.o.nowMs())) {
        this.o.logger.info({ jobId }, 'jobs: one-off job retired after its first ok fire');
      }
    } catch (err) {
      this.o.logger.error(
        { jobId, err },
        'jobs: failed to retire one-off job after a successful fire',
      );
    }
  }
}
