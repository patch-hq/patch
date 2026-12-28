// A job's gate: a command asked of a host before a fire begins. Nothing about the
// fire is touched until it answers, so a held fire costs one cheap command and
// leaves nothing behind. A gate asks about now, so one in flight when the server
// restarts is lost and the next tick asks again.

import type { Logger } from 'pino';
import type { Deadlines } from './deadlines.js';
import type { JobExecRequestEvent, JobExecResultEvent, WireEvent } from '@patch/wire';
import { GATE_DEFAULT_TIMEOUT_MS, gateVerdict } from '@patch/wire/jobs';
import type { JobGate } from '@patch/wire/jobs';
import { digestPayload } from './logs.js';
import { execTail, type Outcomes, type RunTrigger } from './outcomes.js';
import type { Job } from './types.js';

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

export class Gate {
  private readonly gating = new Map<string, GatingFire>();

  constructor(private readonly o: GateOptions) {}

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
    if (!this.o.sendToHost(event)) {
      this.gating.delete(gateKey(fireId));
      this.o.deadlines.clear(gateDeadline(fireId));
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
    const key = gateKey(event.fireId);
    const fire = this.gating.get(key);
    if (!fire) return false;
    this.gating.delete(key);
    this.o.deadlines.clear(gateDeadline(event.fireId));
    this.settle(fire, event);
    return true;
  }

  /** The host never answered: the fire is a fault, not a vanished question. */
  timedOut(fireId: string): void {
    const fire = this.gating.get(gateKey(fireId));
    if (!fire) return;
    this.gating.delete(gateKey(fireId));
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
