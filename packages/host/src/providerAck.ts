// Whether the provider took a turn's message is a fact in the records the turn
// produced, never something a caller asserts (spec/12 § Continue). A turn's
// records are the runner's `out.jsonl` for a turn under a runner, and the
// envelopes the host consumed for one run in-process; both go through the same
// test. The record Claude Code writes first, `command_lifecycle: queued`, exists
// in every runner log, whichever host version started the runner.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { inspectTurnDir, turnDirFor, type DurableTurnConfig } from './durableTurn.js';
import { RUNNER_OUT } from './turnRunner.js';

/** Setup traffic a provider answers before it has been given a message, and refusals. */
const NOT_OUTPUT = new Set([
  'control_response',
  'control_request',
  'control_cancel_request',
  'error',
]);
/** JSON-RPC notifications a Codex or ACP agent only sends once it holds the turn. */
const TURN_METHODS = new Set(['turn/started', 'session/update']);

/** Whether `record` is output the provider produced for a message it took. */
function isTurnOutput(record: unknown): boolean {
  if (typeof record !== 'object' || record === null) return false;
  const { type, method } = record as { type?: unknown; method?: unknown };
  if (typeof method === 'string') return TURN_METHODS.has(method);
  return typeof type === 'string' && !NOT_OUTPUT.has(type);
}

/** Whether any of a turn's records shows the provider took its message. */
export function acknowledged(records: Iterable<unknown>): boolean {
  for (const record of records) if (isTurnOutput(record)) return true;
  return false;
}

function* jsonLines(path: string): Generator<unknown> {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line === '') continue;
    try {
      yield JSON.parse(line);
    } catch {
      continue;
    }
  }
}

/**
 * Whether the runner directory for `chatId`'s turn `localId` shows its message was taken. A
 * directory that cannot be read says nothing, and nothing is never read as "not taken": the
 * provider may have it, so the turn is carried on rather than sent again.
 */
export function runnerAcknowledged(
  config: DurableTurnConfig,
  chatId: string,
  localId: string | undefined,
  log: Pick<Logger, 'error'>,
): boolean {
  const dir = turnDirFor(config, chatId);
  try {
    if (localId === undefined || inspectTurnDir(dir)?.localId !== localId) return false;
    const out = join(dir, RUNNER_OUT);
    return existsSync(out) && acknowledged(jsonLines(out));
  } catch (err) {
    log.error(
      { chatId, dir, err },
      'the turn directory is unreadable; taking the message as taken',
    );
    return true;
  }
}
