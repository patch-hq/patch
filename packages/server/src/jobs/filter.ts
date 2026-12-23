// JSONata filters: the one module that parses and evaluates them. A null or
// empty filter always passes. A filter that cannot be parsed or evaluated, or
// that runs past its bounds, throws FilterError: the caller logs it and skips
// the run, and never treats a bad filter as "pass".
//
// Evaluation runs in a child process (`./filter-process.ts`), because a JSONata
// expression can loop without ever yielding or build without end: neither may
// cost the server. One kept process takes one evaluation at a time; it is
// killed and replaced when an evaluation overruns its time, and dies on its own
// when one overruns its memory.

import jsonata from 'jsonata';
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
/** How many evaluations may wait for the process; one past this is refused. */
export const FILTER_MAX_WAITING = 1000;
/** The process's heap, enough for the largest webhook body: a filter that builds more is stopped. */
const FILTER_HEAP_MB = 256;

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

// A process of its own, not a thread: V8 running out of heap can abort the whole
// process it happens in, so it must not happen in the server's.
const waiting: Evaluation[] = [];
let evaluator: ChildProcess | null = null;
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

/** Hand the process its next evaluation, starting the process if there is none. */
function next(): void {
  if (running !== null) return;
  if (evaluator === null) {
    if (waiting.length > 0) start();
    return;
  }
  if (!ready) return;
  const current = evaluator;
  const evaluation = waiting.shift();
  // An idle evaluator does not keep the server running; one with work does.
  if (evaluation === undefined) {
    hold(current, false);
    return;
  }
  hold(current, true);
  const deadline = setTimeout(() => {
    // The process is stuck inside the expression; only ending it frees it.
    stop(current);
    settle(
      new FilterError(
        `the filter took longer than ${FILTER_EVALUATION_MS} ms to evaluate and was stopped`,
      ),
    );
  }, FILTER_EVALUATION_MS);
  running = { evaluation, deadline };
  const unsent = (err: unknown): void => {
    if (running?.evaluation !== evaluation) return;
    stop(current);
    settle(
      new FilterError(
        `the filter's input could not be passed to the evaluator: ${String(err)}`,
        err,
      ),
    );
  };
  try {
    current.send(
      { expr: evaluation.expr, data: evaluation.data } satisfies FilterRequest,
      (err) => {
        if (err) unsent(err);
      },
    );
  } catch (err) {
    unsent(err);
  }
}

function hold(current: ChildProcess, busy: boolean): void {
  if (busy) {
    current.ref();
    current.channel?.ref();
  } else {
    current.unref();
    current.channel?.unref();
  }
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

function stop(current: ChildProcess): void {
  if (evaluator !== current) return;
  evaluator = null;
  ready = false;
  current.kill('SIGKILL');
}

/** The evaluator's module: the built `.js` beside this file, or the `.ts` source through tsx. */
function spawnEvaluator(): ChildProcess {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = join(here, 'filter-process.js');
  const [module, args] = existsSync(built)
    ? [built, []]
    : [join(here, 'ts-child-boot.mjs'), [pathToFileURL(join(here, 'filter-process.ts')).href]];
  return fork(module, args, {
    execArgv: [`--max-old-space-size=${FILTER_HEAP_MB}`],
    // It evaluates a stored expression: it is given none of the server's environment.
    env: {},
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
}

function start(): void {
  const current = spawnEvaluator();
  evaluator = current;
  current.on('message', (message: FilterAnswer | 'ready') => {
    if (evaluator !== current) return;
    if (message === 'ready') {
      ready = true;
      next();
    } else if ('pass' in message) {
      settle(message.pass);
    } else {
      settle(new FilterError(message.error));
    }
  });
  // A process that dies takes the evaluation it was running with it; one that
  // never became ready cannot run any, so everything waiting is refused
  // rather than starting process after process.
  const died = (reason: string, cause?: unknown): void => {
    if (evaluator !== current) return;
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
  current.on('error', (err) => died(`the filter evaluator failed: ${err.message}`, err));
  current.on('exit', (code, signal) =>
    // V8 ends a process that is out of heap by aborting it.
    died(
      signal === 'SIGABRT' || signal === 'SIGTRAP' || code === 134
        ? `the filter used more memory than it is allowed (${FILTER_HEAP_MB} MB) and was stopped`
        : `the filter evaluator stopped unexpectedly (${signal ?? `exit ${code}`})`,
    ),
  );
}
