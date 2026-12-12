/** `total_cost_usd` on a Claude Code `result` message, when it carries one. */
export function resultCostUsd(msg: unknown): number | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'result') return undefined;
  const cost = m['total_cost_usd'];
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/**
 * What each `result` in one Claude Code process cost on its own.
 *
 * `total_cost_usd` is the process's running total, not the turn's: a process
 * that answers two prompts reports the first's cost again inside the second's.
 * Counting each reading whole charged a Bedrock account for every earlier turn
 * of a warm session again on every turn. One tracker per process (per query):
 * its first reading is that reading; each later one is what it adds. A total
 * that went DOWN is a process this tracker has not seen before, so it is
 * counted whole rather than as nothing.
 */
export function createResultCostDelta(): (msg: unknown) => number | undefined {
  let last: number | undefined;
  return (msg) => {
    const total = resultCostUsd(msg);
    if (total === undefined) return undefined;
    const delta = last === undefined || total < last ? total : total - last;
    last = total;
    return delta;
  };
}

/**
 * The error text of a `result` message that is reporting a FAILURE — or
 * undefined when the turn genuinely succeeded.
 *
 * Claude Code reports a failed turn two different ways, and neither is a thrown
 * error:
 *
 *   - `subtype: 'success'` with `is_error: true`, the message in `result`. This
 *     is how a spend limit arrives.
 *   - `subtype: 'error_during_execution' | 'error_max_turns' | …`, the messages
 *     in `errors[]`.
 *
 * Patch read neither. `translateSdkMessage` took `result` as the turn's text and
 * emitted a plain `result` envelope, so the turn SETTLED — chat idle, no error,
 * nothing to retry, and the failure text delivered as though the agent had said
 * it. That is how dozens of chats sat there reading as finished with "You've hit
 * your monthly spend limit" as their last word: no error state, no auto-resume,
 * no icon, nothing for a human to notice. The SDK only throws when the process
 * ALSO exits non-zero, which is why some of them errored properly and others
 * looked fine — the same failure, two different outcomes, decided by whether the
 * CLI happened to exit cleanly afterwards.
 */
export function resultErrorText(msg: unknown): string | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'result') return undefined;
  const subtype = typeof m['subtype'] === 'string' ? m['subtype'] : undefined;
  const isError = m['is_error'] === true;
  if (!isError && (subtype === undefined || subtype === 'success')) return undefined;
  // A Bedrock run stopped at its share of the monthly cap (spec/10 § Spending caps).
  if (subtype === 'error_max_budget_usd') {
    return "Stopped at this turn's share of the Bedrock monthly spending cap";
  }
  // Prefer the specific text over the subtype label: "You've hit your monthly
  // spend limit · resets 8pm" is what the rate-limit and account-failover
  // predicates match on, and what a person needs to read.
  // Claude Code pads `errors` with an empty string beside a session-crash
  // report, which joined into "; [session_crash] ..." — only the entries that
  // say something are kept.
  const errors = m['errors'];
  if (Array.isArray(errors)) {
    const said = errors.map((e) => String(e).trim()).filter((e) => e.length > 0);
    if (said.length > 0) return said.join('; ');
  }
  const result = m['result'];
  if (typeof result === 'string' && result.trim().length > 0) return result;
  return subtype ?? 'unknown error';
}

/**
 * The error text of an ASSISTANT message that is really an injected failure
 * notice — or undefined when it is genuine model output.
 *
 * The third way Claude Code reports a failed turn, and the one that survived the
 * `result` fix: it injects a SYNTHETIC assistant message carrying the provider's
 * message, then ends the turn normally. In the transcript that entry is stamped
 * `isApiErrorMessage: true`, `model: "<synthetic>"`, with `apiErrorStatus` and
 * `quotaLimits` alongside; over the SDK it arrives as an `assistant` message with
 * the typed `error` field set ('rate_limit', 'billing_error', ...).
 *
 * Patch rendered it as the agent's own words. So a chat receiving a Todoist event
 * every few minutes answered each one with "You've hit your monthly spend limit"
 * and settled DONE — 492 of them across 141 sessions today, ticked green in the
 * sidebar, with nothing retrying any of it.
 *
 * Detected on the typed `error` field, NOT on the text: an agent quoting the
 * phrase must not be treated as a failure, and one was doing exactly that —
 * writing the reason into a Todoist comment to mark its own task failed. The
 * synthetic-model check is the fallback for an SDK that does not set `error`, and
 * it is paired with a limit/API-error signature so a benign synthetic notice is
 * left alone.
 */
export function assistantErrorText(msg: unknown): string | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'assistant') return undefined;
  const inner = (m['message'] ?? {}) as Record<string, unknown>;
  const text = Array.isArray(inner['content'])
    ? (inner['content'] as Record<string, unknown>[])
        .filter((b) => b && b['type'] === 'text' && typeof b['text'] === 'string')
        .map((b) => String(b['text']))
        .join('\n')
        .trim()
    : '';

  // Three checks, all STRUCTURAL — a field's presence or a typed value, nothing
  // parsed out of prose. A synthetic message with none of these fields is not
  // called a failure on the strength of what it says.
  //
  // 1. The SDK's own typed field. Documented, part of the contract, and says
  //    both THAT this is an error and which kind.
  const errorKind = typeof m['error'] === 'string' ? m['error'] : undefined;
  if (errorKind !== undefined) {
    return text.length > 0 ? text : `assistant error: ${errorKind}`;
  }
  // 2. The transcript's own marker, where the SDK passes it through.
  if (m['isApiErrorMessage'] === true) {
    return text.length > 0 ? text : 'api error (no text)';
  }
  // 3. Fields that only exist ON an error. `apiErrorStatus` is the HTTP status
  //    that failed; `quotaLimits` is the limit that was hit. Neither appears on
  //    a normal message, so their presence is the fact — no prose involved.
  if (m['apiErrorStatus'] !== undefined || m['quotaLimits'] !== undefined) {
    const status = m['apiErrorStatus'];
    return text.length > 0 ? text : `api error${status === undefined ? '' : ` ${String(status)}`}`;
  }
  return undefined;
}

/**
 * Did this assistant message come from the MODEL at all?
 *
 * A real turn consumes input tokens; an injected notice consumes none and is
 * stamped `<synthetic>`. Structural, so it holds whatever the notice says — and
 * it is what lets the caller notice a turn that produced nothing real even when
 * none of the error markers above fired. That is the case that has bitten twice
 * now: a failure patch had no idea was a failure.
 */
export function isModelOutput(msg: unknown): boolean {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'assistant') return false;
  const inner = (m['message'] ?? {}) as Record<string, unknown>;
  if (inner['model'] === '<synthetic>') return false;
  const usage = (inner['usage'] ?? {}) as Record<string, unknown>;
  // Absent usage is treated as real: an older CLI may not report it, and calling
  // a genuine turn fake is worse than missing a fake one here — the error
  // markers above are the primary defence, this is only the safety net.
  if (usage['input_tokens'] === undefined) return true;
  return Number(usage['input_tokens']) > 0;
}

/**
 * Fail the turn when Claude Code reported an error result.
 *
 * Thrown rather than emitted as some new envelope kind so it lands in the ONE
 * place that already knows what to do with a failed turn: the rate-limit park,
 * the account failover, the retry ladder and the `chat.error` the surfaces
 * render. The message is prefixed exactly as the SDK's own transport-level throw
 * prefixes it, so every predicate matching on that text keeps working whichever
 * way the failure arrived.
 */
/**
 * The limit an error message states, as structured data rather than prose.
 *
 * Claude Code puts it on the synthetic assistant message alongside the text:
 *
 *   "quotaLimits": { "status": "rejected", "resetsAt": 1788804000,
 *                    "rateLimitType": "five_hour", ... }
 *   "error": "rate_limit", "apiErrorStatus": 429
 *
 * Every consumer downstream used to read the PROSE instead — deciding "is this
 * an account limit?" by substring and recovering the reset time by parsing
 * "· your session limit resets 6pm (UTC)". The structured field was sitting
 * right there on the same message and was thrown away at the error boundary
 * below. Prose is a worse source twice over: a wording change breaks it
 * silently, and a stated hour has to be re-derived into an instant, where the
 * exact epoch needs no interpretation at all.
 *
 * `resetsAt` is in SECONDS here (1788804000 = 2026-09-07T18:00Z, the "6pm
 * (UTC)" that message states) while everything inside Patch works in ms, so it
 * is normalised on the way out. Anything already large enough to be ms is left
 * alone rather than multiplied into the year 58000.
 */
export interface LimitFacts {
  /** The SDK's typed error kind: 'rate_limit', 'billing_error', … */
  kind?: string;
  /** 'allowed' | 'allowed_warning' | 'rejected' — 'rejected' means blocked NOW. */
  status?: string;
  /** Which window was hit: 'five_hour', 'seven_day', … */
  rateLimitType?: string;
  /** When it lifts, epoch MILLISECONDS. */
  resetsAt?: number;
}

/** Seconds or milliseconds in, milliseconds out. */
export function toEpochMs(value: number): number {
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
}

export function limitFactsOf(msg: unknown): LimitFacts | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  const facts: LimitFacts = {};
  if (typeof m['error'] === 'string') facts.kind = m['error'];
  const quota = m['quotaLimits'];
  if (typeof quota === 'object' && quota !== null) {
    const q = quota as Record<string, unknown>;
    if (typeof q['status'] === 'string') facts.status = q['status'];
    if (typeof q['rateLimitType'] === 'string') facts.rateLimitType = q['rateLimitType'];
    if (typeof q['resetsAt'] === 'number') facts.resetsAt = toEpochMs(q['resetsAt']);
  }
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/**
 * A failed turn, carrying what the provider said about it in structured form.
 *
 * The text is still the message — every existing predicate matches on it — but
 * `limit` rides along so the rate-limit park can use an exact reset instant and
 * a typed status instead of re-reading the sentence it came from.
 */
export class TurnFailedError extends Error {
  readonly limit: LimitFacts | undefined;
  /** The provider's own fact that this is trouble on its side that passes (a 5xx, `server_error`, an overload), not a refusal. */
  readonly passing: boolean;
  /** The provider's own fact that this request is refused for good (a 400, an unknown model, a missing install): sending it again cannot help. */
  readonly permanent: boolean;
  constructor(message: string, limit: LimitFacts | undefined, passing = false, permanent = false) {
    super(message);
    this.name = 'TurnFailedError';
    this.limit = limit;
    this.passing = passing;
    this.permanent = permanent;
  }
}

/** Claude Code's typed facts for an error: an HTTP 5xx, or the SDK's own `server_error` kind. */
function claudeTroublePasses(msg: Record<string, unknown>): boolean {
  const status = msg['api_error_status'] ?? msg['apiErrorStatus'];
  return (typeof status === 'number' && status >= 500) || msg['error'] === 'server_error';
}

/** Claude Code's typed facts for a refusal that stays: an HTTP 4xx other than a timeout, a conflict or a rate limit, or the SDK's own `invalid_request` kind. */
function claudeRefusedForGood(msg: Record<string, unknown>): boolean {
  const status = msg['api_error_status'] ?? msg['apiErrorStatus'];
  if (typeof status === 'number')
    return status >= 400 && status < 500 && ![408, 409, 429].includes(status);
  return msg['error'] === 'invalid_request';
}

/**
 * The limit a `rate_limit_event` says is rejected, or undefined for any other
 * message. The event is its own message: it can arrive BEFORE or beside the
 * failing result rather than on it, so the turn remembers it and the failure
 * picks it up (`mergeRejectedLimit`).
 */
export function rejectedLimitOfEvent(msg: unknown): LimitFacts | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'rate_limit_event') return undefined;
  const info = m['rate_limit_info'];
  if (typeof info !== 'object' || info === null) return undefined;
  const i = info as Record<string, unknown>;
  if (i['status'] !== 'rejected') return undefined;
  return {
    status: 'rejected',
    ...(typeof i['rateLimitType'] === 'string' ? { rateLimitType: i['rateLimitType'] } : {}),
    ...(typeof i['resetsAt'] === 'number' ? { resetsAt: toEpochMs(i['resetsAt']) } : {}),
  };
}

/** The failure's own facts, filled in from a rejected event the turn saw. */
export function mergeRejectedLimit(
  own: LimitFacts | undefined,
  rejected: LimitFacts | undefined,
): LimitFacts | undefined {
  if (rejected === undefined) return own;
  return { ...rejected, ...own, status: own?.status ?? rejected.status };
}

/** Per-turn memory of the last rejected `rate_limit_event`. */
export function createLimitEventMemory(): {
  note(msg: unknown): void;
  assertNotAnError(msg: unknown): void;
} {
  let rejected: LimitFacts | undefined;
  return {
    note(msg) {
      rejected = rejectedLimitOfEvent(msg) ?? rejected;
    },
    assertNotAnError(msg) {
      assertResultNotAnError(msg, rejected);
    },
  };
}

function assertResultNotAnError(msg: unknown, rejected?: LimitFacts): void {
  const text = resultErrorText(msg) ?? assistantErrorText(msg);
  if (text !== undefined) {
    throw new TurnFailedError(
      `Claude Code returned an error result: ${text}`,
      mergeRejectedLimit(limitFactsOf(msg), rejectedForWindowNamedIn(text, rejected)),
      claudeTroublePasses(msg as Record<string, unknown>),
      claudeRefusedForGood(msg as Record<string, unknown>),
    );
  }
}

/**
 * The earlier rejected event, unless the failure's own text names a DIFFERENT
 * window. "You've hit your session limit · resets 7pm" after a rejected
 * `seven_day` event is about the five-hour window; borrowing the event's reset
 * put a weekly Tuesday on the account switch banner and sidelined accounts
 * that were not out (28 Oct 2026). Text that names no window keeps the event.
 */
export function rejectedForWindowNamedIn(
  text: string,
  rejected: LimitFacts | undefined,
): LimitFacts | undefined {
  const type = rejected?.rateLimitType;
  if (type === undefined) return rejected;
  const named = /session limit/i.test(text)
    ? 'five_hour'
    : /(?:weekly|week) limit/i.test(text)
      ? 'seven_day'
      : undefined;
  if (named === undefined) return rejected;
  const eventWindow =
    type === 'five_hour' ? 'five_hour' : type.startsWith('seven_day') ? 'seven_day' : type;
  return eventWindow === named ? rejected : undefined;
}

/**
 * The stop reason of the model's latest message, carried forward otherwise.
 * With partial messages on, Claude Code's `assistant` messages carry no stop
 * reason (one per content block, emitted before the message ends): it arrives
 * on the `message_delta` stream event. A new message, or a user message, clears it.
 */
export function noteStopReason(msg: unknown, previous: string | undefined): string | undefined {
  const m = msg as {
    type?: unknown;
    parent_tool_use_id?: unknown;
    message?: { stop_reason?: unknown };
    event?: { type?: unknown; delta?: { stop_reason?: unknown } };
  } | null;
  if (m?.type === 'user') return undefined;
  if (m?.type === 'stream_event') {
    if (m.event?.type === 'message_start') return undefined;
    const reason = m.event?.type === 'message_delta' ? m.event.delta?.stop_reason : undefined;
    return typeof reason === 'string' ? reason : previous;
  }
  if (m?.type !== 'assistant') return previous;
  // A sub-agent finishing its own reply says nothing about the main turn.
  if (typeof m.parent_tool_use_id === 'string') return previous;
  const reason = m.message?.stop_reason;
  return typeof reason === 'string' ? reason : previous;
}

/** How a Claude process ended: its exit code, or the signal that killed it. */
export interface ProcessExit {
  code: number | null;
  signal: string | null;
}
