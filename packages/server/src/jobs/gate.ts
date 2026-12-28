// A job's gate: a command asked of a host before a fire begins. Nothing about the
// fire is touched until it answers, so a held fire costs one cheap command and
// leaves nothing behind. A gate asks about now, so one in flight when the server
// restarts is never asked again: a scheduled job's next tick asks afresh, and any
// other fire (a webhook, a followed job, a manual run) is told so in its run row.

import type { Logger } from 'pino';
import type { Deadlines } from './deadlines.js';
import type { JobExecRequestEvent, JobExecResultEvent, WireEvent } from '@patch/wire';
import { GATE_DEFAULT_TIMEOUT_MS, gateVerdict } from '@patch/wire/jobs';
import type { JobGate, JobGateTestResult } from '@patch/wire/jobs';
import type { FireDir } from './fire-dir.js';
import { digestPayload } from './logs.js';
import { execTail, type Outcomes, type RunTrigger } from './outcomes.js';
import { scheduledTrigger } from './rules.js';
import type { Job } from './types.js';

/** The job id a test of a check is asked under: it belongs to no job. */
export const GATE_TEST_JOB_ID = 'gate-test';

/** A check in flight that a restart would otherwise lose without a word. */
export interface GateRecord {
  jobId: string;
  trigger: RunTrigger;
  payloadDigest: string;
  hostId: string;
  folder: string;
}

/**
 * What a passing gate hands to the fire it let through. `gateOutput` is both
 * streams, for the run row a person reads. `gateStdout` is the half the action
 * may read: stderr is where a shell's accidents land, and a traceback read as a
 * briefing is how a broken gate becomes a confidently wrong agent.
 */
export interface GatePassed {
  gateOutput: string;
  gateStdout: string;
}

interface GatingFire {
  gate: JobGate;
  job: Job;
  payload: unknown;
  trigger: RunTrigger;
  payloadDigest: string;
}

export interface GateAsked {
  status: 'gating' | 'rejected';
  id: string;
  event?: JobExecRequestEvent;
}

export interface GateOptions {
  outcomes: Pick<Outcomes, 'gateUnasked' | 'gateStopped'>;
  logger: Logger;
  nowMs: () => number;
  newId: () => string;
  deadlines: Deadlines;
  /** The checks in flight for fires that no later tick will repeat. */
  ledger: FireDir<GateRecord>;
  /** How long past its own timeout a gate has to be answered before it is a fault. */
  answerSlackMs: number;
  hostOnline: (hostId: string) => boolean;
  /** False when the request could not be sent. */
  sendToHost: (event: WireEvent) => boolean;
  /** The gate let the fire through. */
  passed: (job: Job, payload: unknown, trigger: RunTrigger, gate: GatePassed) => void;
}

const gateKey = (fireId: string): string => `gate-${fireId}`;
/** The deadline key a gate in flight is waited on under. */
export const gateDeadline = (fireId: string): string => `gate:${fireId}`;

/** A bare `exit 1` gets its own words: the mistake a hand-written gate makes is not knowing that 1 means hold and a hold must say why. */
function faultMessage(exitCode: number | null, hostError: string | undefined): string {
  if (exitCode === 1) {
    return 'gate exited 1, which means hold, but printed no reason on stdout — a hold must say why, so this is a fault rather than a quiet week';
  }
  if (hostError !== undefined) return hostError;
  return `gate exited ${exitCode === null ? 'without a code' : String(exitCode)}`;
}

const recordName = (fireId: string): string => `${fireId}.json`;

/** What a test of a check found, from what the check did: the same reading a real fire gets. */
function testResult(event: JobExecResultEvent): JobGateTestResult {
  const { exitCode, stdout } = event;
  const verdict = gateVerdict(exitCode, stdout);
  if (verdict === 'run') return { result: 'run', exitCode, stdout };
  if (verdict === 'hold') return { result: 'skip', reason: stdout.trim(), exitCode, stdout };
  const why = faultMessage(exitCode, event.error);
  const stderr = event.stderr.trim();
  return {
    result: 'broken',
    reason: stderr.length > 0 ? `${why}: ${stderr}` : why,
    exitCode,
    stdout,
  };
}

export class Gate {
  private readonly gating = new Map<string, GatingFire>();
  private readonly testing = new Map<string, (result: JobGateTestResult) => void>();

  constructor(private readonly o: GateOptions) {}

  /**
   * Fires whose check was in flight when the server went down. The answer, if it still comes, is
   * ignored (nothing waits for it), so the fire never runs; its row says that. `job` is the job
   * as stored now, null if it is gone.
   */
  recover(job: (jobId: string) => Job | null): void {
    const { ledger, logger } = this.o;
    for (const { name, entry } of ledger.list((bad) => ledger.remove(bad))) {
      const stored = job(entry.jobId);
      if (stored === null) {
        logger.warn({ jobId: entry.jobId }, 'jobs: a check was in flight for a job that is gone');
      } else {
        this.o.outcomes.gateUnasked(
          stored,
          entry,
          entry.trigger,
          entry.payloadDigest,
          `the server restarted while the check on host ${entry.hostId} was running, so the fire did not start`,
        );
      }
      ledger.remove(name);
    }
  }

  /**
   * Asks a check once, for a person trying it. The same request, the same reading of the answer
   * and the same time limit as a real fire; nothing is recorded and no job is involved.
   */
  test(gate: JobGate, payload: unknown): Promise<JobGateTestResult> {
    const broken = (reason: string): JobGateTestResult => ({
      result: 'broken',
      reason,
      exitCode: null,
      stdout: '',
    });
    if (!this.o.hostOnline(gate.hostId)) {
      return Promise.resolve(
        broken(`host ${gate.hostId} is offline, so the check could not be asked`),
      );
    }
    const fireId = this.o.newId();
    const timeoutMs = gate.timeoutMs ?? GATE_DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
      this.testing.set(fireId, resolve);
      this.o.deadlines.set(gateDeadline(fireId), this.o.nowMs() + timeoutMs + this.o.answerSlackMs);
      const sent = this.o.sendToHost({
        type: 'job.exec_request',
        hostId: gate.hostId,
        jobId: GATE_TEST_JOB_ID,
        fireId,
        folder: gate.folder,
        command: gate.command,
        timeoutMs,
        payload,
      });
      if (!sent) {
        this.testing.delete(fireId);
        this.o.deadlines.clear(gateDeadline(fireId));
        resolve(broken(`the request could not be sent to host ${gate.hostId}`));
      }
    });
  }

  /**
   * A gate that cannot be asked has said nothing, and a fire never proceeds on a
   * signal nobody read. It is not buffered either: replaying the question hours
   * later would answer "is this due?" for the wrong time.
   */
  ask(gate: JobGate, job: Job, payload: unknown, trigger: RunTrigger): GateAsked {
    const fireId = this.o.newId();
    const payloadDigest = digestPayload(payload);
    if (!this.o.hostOnline(gate.hostId)) {
      this.unasked(
        { gate, job, trigger, payloadDigest },
        `gate host ${gate.hostId} is offline, so the gate could not be asked`,
      );
      this.o.logger.warn(
        { jobId: job.id, fireId, hostId: gate.hostId },
        'jobs: gate host offline, fire not dispatched',
      );
      return { status: 'rejected', id: fireId };
    }
    const timeoutMs = gate.timeoutMs ?? GATE_DEFAULT_TIMEOUT_MS;
    const event: JobExecRequestEvent = {
      type: 'job.exec_request',
      hostId: gate.hostId,
      jobId: job.id,
      fireId,
      folder: gate.folder,
      command: gate.command,
      timeoutMs,
      payload,
    };
    this.gating.set(gateKey(fireId), { gate, job, payload, trigger, payloadDigest });
    this.o.deadlines.set(gateDeadline(fireId), this.o.nowMs() + timeoutMs + this.o.answerSlackMs);
    // Written before the request goes, so a restart between the two still leaves its word.
    if (!scheduledTrigger(trigger)) {
      this.o.ledger.put(recordName(fireId), {
        jobId: job.id,
        trigger,
        payloadDigest,
        hostId: gate.hostId,
        folder: gate.folder,
      });
    }
    if (!this.o.sendToHost(event)) {
      this.gating.delete(gateKey(fireId));
      this.o.deadlines.clear(gateDeadline(fireId));
      this.o.ledger.remove(recordName(fireId));
      this.unasked(
        { gate, job, trigger, payloadDigest },
        `the gate request could not be sent to host ${gate.hostId}, so the gate could not be asked`,
      );
      this.o.logger.warn(
        { jobId: job.id, fireId, hostId: gate.hostId },
        'jobs: gate request not sent, fire not dispatched',
      );
      return { status: 'rejected', id: fireId };
    }
    return { status: 'gating', id: fireId, event };
  }

  /** Settles the fire if this result answers a gate; false when it is not a gate's. */
  answer(event: JobExecResultEvent): boolean {
    const test = this.testing.get(event.fireId);
    if (test) {
      this.testing.delete(event.fireId);
      this.o.deadlines.clear(gateDeadline(event.fireId));
      test(testResult(event));
      return true;
    }
    const key = gateKey(event.fireId);
    const fire = this.gating.get(key);
    if (!fire) return false;
    this.gating.delete(key);
    this.o.deadlines.clear(gateDeadline(event.fireId));
    // Answered: no longer in flight, whatever becomes of the fire next.
    this.o.ledger.remove(recordName(event.fireId));
    this.settle(fire, event);
    return true;
  }

  /** The host never answered: the fire is a fault, not a vanished question. */
  timedOut(fireId: string): void {
    const test = this.testing.get(fireId);
    if (test) {
      this.testing.delete(fireId);
      test({
        result: 'broken',
        reason: 'the host did not answer the check in time',
        exitCode: null,
        stdout: '',
      });
      return;
    }
    const fire = this.gating.get(gateKey(fireId));
    if (!fire) return;
    this.gating.delete(gateKey(fireId));
    this.o.ledger.remove(recordName(fireId));
    this.unasked(
      fire,
      `gate host ${fire.gate.hostId} did not answer the gate, so the fire was not dispatched`,
    );
    // A warning, like an offline host: the run log carries the fault, and a host
    // that is slow or gone is the user's to look at, not a Patch bug to auto-file.
    this.o.logger.warn(
      { jobId: fire.job.id, fireId, hostId: fire.gate.hostId },
      'jobs: gate unanswered, fire not dispatched',
    );
  }

  private unasked(
    fire: Pick<GatingFire, 'gate' | 'job' | 'trigger' | 'payloadDigest'>,
    error: string,
  ): void {
    this.o.outcomes.gateUnasked(fire.job, fire.gate, fire.trigger, fire.payloadDigest, error);
  }

  private settle(fire: GatingFire, event: JobExecResultEvent): void {
    const { job, payload, trigger, payloadDigest } = fire;
    const { exitCode, stdout } = event;
    const output = execTail(event);
    const verdict = gateVerdict(exitCode, stdout);
    if (verdict === 'run') {
      this.o.passed(job, payload, trigger, { gateOutput: output, gateStdout: stdout });
      return;
    }
    this.o.outcomes.gateStopped(job, trigger, payloadDigest, {
      verdict,
      exitCode,
      output,
      ...(verdict === 'fault' ? { error: faultMessage(exitCode, event.error) } : {}),
    });
    if (verdict === 'fault') {
      this.o.logger.error(
        { jobId: job.id, exitCode, err: event.error },
        'jobs: gate faulted, fire not dispatched',
      );
    }
  }
}
