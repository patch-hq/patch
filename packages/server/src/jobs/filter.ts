// JSONata filters: the one module that parses and evaluates them. A null or
// empty filter always passes. A filter that cannot be parsed or evaluated, or
// that runs past its bounds, throws FilterError: the caller logs it and skips
// the run, and never treats a bad filter as "pass".
//
// Evaluation runs on a worker thread (`./filter-worker.ts`), because a JSONata
// expression can loop without ever yielding and would otherwise stop the whole
// server. One kept thread takes one evaluation at a time; it is terminated and
// replaced when an evaluation overruns its time or the thread its memory.

import jsonata from 'jsonata';
import type { Worker } from 'node:worker_threads';
import { startWorker } from '../db/worker-start.js';

export class FilterError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'FilterError';
  }
}

/** How long one evaluation may run. An ordinary filter takes well under a millisecond. */
export const FILTER_EVALUATION_MS = 500;
/** How many evaluations may wait for the thread; one past this is refused. */
export const FILTER_MAX_WAITING = 1000;
/** The thread's memory: a filter that builds more than this is stopped. */
const WORKER_LIMITS = { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 };

export interface FilterRequest {
  expr: string;
  data: unknown;
}
export type FilterAnswer = { pass: boolean } | { error: string };

/**
 * The root object every trigger type's filter is evaluated against (spec/08
 * § Filter): `payload` for the trigger-specific data, plus a plain `now`
 * field (ISO 8601, this fire's instant) so a filter can express a date-bounded
 * condition — "every Friday, starting 1 May 2027" — as an ordinary field
 * comparison (`now >= "2027-05-01T00:00:00.000Z"`) rather than reaching for a
 * function call like `$now()`.
 *
 * That distinction matters beyond style: `now` as a real field round-trips
 * through a structured filter EDITOR (the web Jobs UI's Starts/Stops widget,
 * built on `react-querybuilder`'s `parseJSONata`/`formatQuery`) because that
 * library's grammar understands `field op value`, not an arbitrary expression
 * on the left — `$now() >= "..."` parses back to an EMPTY rule set (silently
 * unrecognised), and quoting it as a field name (`` `$now()` ``) parses but
 * evaluates to `undefined` (a literal, nonexistent field lookup, not a
 * function call) — both dead ends. A plain `now` field has neither problem.
 *
 * One helper, called from every trigger's ingress (cron, recurrence, webhook) so `now` means the same thing — and is spelled the same
 * way — everywhere a filter can see it.
 */
export function filterContext(
  nowMs: number,
  data: unknown,
  headers?: Record<string, string>,
): { payload: unknown; now: string; headers?: Record<string, string> } {
  return { payload: data, now: new Date(nowMs).toISOString(), ...(headers ? { headers } : {}) };
}

/** Why `expr` is not valid JSONata, or null when it is. Parsing cannot loop, so it runs inline. */
export function filterSyntaxError(expr: string): string | null {
  try {
    jsonata(expr);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

interface Evaluation extends FilterRequest {
  resolve: (pass: boolean) => void;
  reject: (err: FilterError) => void;
}

const waiting: Evaluation[] = [];
let worker: Worker | null = null;
let ready = false;
let running: { evaluation: Evaluation; deadline: NodeJS.Timeout } | null = null;

export function evaluateFilter(
  expr: string | null | undefined,
  payload: unknown,
): Promise<boolean> {
  if (expr === null || expr === undefined || expr.trim() === '') return Promise.resolve(true);
  return new Promise<boolean>((resolve, reject) => {
    if (waiting.length >= FILTER_MAX_WAITING) {
      reject(
        new FilterError(
          `too many filters are waiting to be evaluated (${FILTER_MAX_WAITING}), so this one was not`,
        ),
      );
      return;
    }
    waiting.push({ expr, data: payload, resolve, reject });
    next();
  });
}

/** Hand the thread its next evaluation, starting the thread if there is none. */
function next(): void {
  if (running !== null) return;
  if (worker === null) {
    if (waiting.length > 0) start();
    return;
  }
  if (!ready) return;
  const current = worker;
  const evaluation = waiting.shift();
  // An idle thread does not keep the process running; one with work does.
  if (evaluation === undefined) {
    current.unref();
    return;
  }
  current.ref();
  try {
    current.postMessage({ expr: evaluation.expr, data: evaluation.data } satisfies FilterRequest);
  } catch (err) {
    evaluation.reject(
      new FilterError(
        `the filter's input could not be passed to the evaluator: ${String(err)}`,
        err,
      ),
    );
    next();
    return;
  }
  const deadline = setTimeout(() => {
    // The thread is stuck inside the expression; only ending it frees it.
    stop(current);
    settle(
      new FilterError(
        `the filter took longer than ${FILTER_EVALUATION_MS} ms to evaluate and was stopped`,
      ),
    );
  }, FILTER_EVALUATION_MS);
  running = { evaluation, deadline };
}

function settle(outcome: boolean | FilterError): void {
  if (running === null) return;
  const { evaluation, deadline } = running;
  running = null;
  clearTimeout(deadline);
  if (typeof outcome === 'boolean') evaluation.resolve(outcome);
  else evaluation.reject(outcome);
  next();
}

function stop(current: Worker): void {
  if (worker !== current) return;
  worker = null;
  ready = false;
  void current.terminate();
}

function start(): void {
  const current = startWorker('../jobs/filter-worker', {}, WORKER_LIMITS);
  worker = current;
  current.on('message', (message: FilterAnswer | 'ready') => {
    if (worker !== current) return;
    if (message === 'ready') {
      ready = true;
      next();
    } else if ('pass' in message) {
      settle(message.pass);
    } else {
      settle(new FilterError(message.error));
    }
  });
  // A thread that dies takes the evaluation it was running with it; one that
  // never became ready cannot run any, so everything waiting is refused
  // rather than starting thread after thread.
  const died = (reason: string, cause?: unknown): void => {
    if (worker !== current) return;
    const started = ready;
    stop(current);
    if (started) {
      settle(new FilterError(reason, cause));
      return;
    }
    for (const evaluation of waiting.splice(0)) {
      evaluation.reject(new FilterError(`the filter evaluator could not start: ${reason}`, cause));
    }
  };
  current.on('error', (err: Error & { code?: string }) =>
    died(
      err.code === 'ERR_WORKER_OUT_OF_MEMORY'
        ? `the filter used more memory than it is allowed (${WORKER_LIMITS.maxOldGenerationSizeMb} MB) and was stopped`
        : `the filter evaluator failed: ${err.message}`,
      err,
    ),
  );
  current.on('exit', (code) => died(`the filter evaluator stopped unexpectedly (exit ${code})`));
}
