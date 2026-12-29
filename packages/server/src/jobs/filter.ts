// JSONata filters: the one module that parses and evaluates them. A null or
// empty filter always passes. A filter that cannot be parsed or evaluated, or
// that runs past its bounds, throws FilterError: the caller logs it and skips
// the run, and never treats a bad filter as "pass".
//
// Evaluation runs in a process of its own (`./filter-process.ts`), because a
// JSONata expression can loop without ever yielding, or take all the memory of
// the process it is in, and either would otherwise stop the whole server. One
// kept process takes one evaluation at a time; it is killed and replaced when an
// evaluation overruns its time or its memory.

import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import jsonata from 'jsonata';
import { FILTER_MEMORY_MB, type FilterAnswer, type FilterRequest } from './filter-protocol.js';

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
/** How many evaluations of one filter may wait for the process; one past this is refused. */
export const FILTER_MAX_WAITING = 1000;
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

/**
 * What waits, by filter. The filters take turns, so one that a sender's payload makes slow holds
 * the others up by one evaluation each and fills no line but its own.
 */
const waiting = new Map<string, Evaluation[]>();
let evaluator: ChildProcess | null = null;
let ready = false;
let running: { evaluation: Evaluation; deadline: NodeJS.Timeout } | null = null;

export function evaluateFilter(
  expr: string | null | undefined,
  payload: unknown,
): Promise<boolean> {
  if (expr === null || expr === undefined || expr.trim() === '') return Promise.resolve(true);
  return new Promise<boolean>((resolve, reject) => {
    const line = waiting.get(expr) ?? [];
    if (line.length >= FILTER_MAX_WAITING) {
      reject(
        new FilterError(
          `too many events are waiting for this filter (${FILTER_MAX_WAITING}), so this one was not evaluated`,
        ),
      );
      return;
    }
    line.push({ expr, data: payload, resolve, reject });
    waiting.set(expr, line);
    next();
  });
}

/** The next evaluation. Its filter goes to the back of the turns. */
function take(): Evaluation | undefined {
  const [turn] = waiting;
  if (turn === undefined) return undefined;
  const [expr, line] = turn;
  waiting.delete(expr);
  if (line.length > 1) waiting.set(expr, line);
  return line.shift();
}

/** Hand the process its next evaluation, starting one if there is none. */
function next(): void {
  if (running !== null) return;
  if (evaluator === null) {
    if (waiting.size > 0) start();
    return;
  }
  if (!ready) return;
  const current = evaluator;
  const evaluation = take();
  // An idle evaluator does not keep the server running; one with work does.
  if (evaluation === undefined) {
    current.unref();
    current.channel?.unref();
    return;
  }
  current.ref();
  current.channel?.ref();
  try {
    current.send({ expr: evaluation.expr, data: evaluation.data } satisfies FilterRequest);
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
    // It is stuck inside the expression; only ending it frees it.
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

function stop(current: ChildProcess): void {
  if (evaluator !== current) return;
  evaluator = null;
  ready = false;
  current.kill('SIGKILL');
}

/** From the built `.js` beside this file, or from the `.ts` source through tsx. */
function startProcess(): ChildProcess {
  const built = join(import.meta.dirname, 'filter-process.js');
  // It runs a stranger's expression, so it gets none of the server's environment (which holds secrets), only
  // what makes the desktop app's executable run as Node.
  const asNode = process.env.ELECTRON_RUN_AS_NODE;
  const env = asNode === undefined ? {} : { ELECTRON_RUN_AS_NODE: asNode };
  const start = (file: string, execArgv: string[]): ChildProcess =>
    fork(file, {
      execArgv,
      env,
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
  if (existsSync(built)) return start(built, []);
  const tsx = pathToFileURL(createRequire(import.meta.filename).resolve('tsx')).href;
  return start(join(import.meta.dirname, 'filter-process.ts'), ['--import', tsx]);
}

function start(): void {
  const current = startProcess();
  evaluator = current;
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
    const refused = [...waiting.values()].flat();
    waiting.clear();
    for (const evaluation of refused) {
      evaluation.reject(new FilterError(`the filter evaluator could not start: ${reason}`, cause));
    }
  };
  const outOfMemory = `the filter used more memory than it is allowed (${FILTER_MEMORY_MB} MB) and was stopped`;
  current.on('message', (message: FilterAnswer) => {
    if (evaluator !== current) return;
    switch (message.kind) {
      case 'ready':
        ready = true;
        next();
        return;
      case 'result':
        settle(message.pass);
        return;
      case 'error':
        settle(new FilterError(message.error));
        return;
      case 'out-of-memory':
        died(outOfMemory);
        return;
      case 'broken':
        died(`the filter evaluator failed: ${message.reason}`);
    }
  });
  current.on('error', (err) => died(`the filter evaluator failed: ${err.message}`, err));
  // V8 aborts the process when one allocation goes far past the thread's bound.
  current.on('exit', (code, signal) =>
    died(
      signal === 'SIGABRT'
        ? outOfMemory
        : `the filter evaluator stopped unexpectedly (${signal ?? `exit ${code}`})`,
    ),
  );
}
