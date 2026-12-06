import { turnKey, type TurnControl, type TurnEnd } from '../turnControl.js';
import { endAfterResult } from '../endAfterResult.js';
import { withLimitStall } from '../limitStall.js';
import type { SdkEnvelope } from '../sdkBackend.js';
import { untilAborted } from '../untilAborted.js';
import { removeFinishedTurn, type DurableTurnConfig } from '../durableTurn.js';
import type { BrowserService } from '../browserService.js';
import type { AgentResponseHooks } from './agentResponseHooks.js';
import type { Delegates } from './delegates.js';
import type { FailureHandler } from './failure.js';
import type { GoalRunner } from './goalRunner.js';
import type { ChatHostCore } from './hostCore.js';
import type { ChatLifecycle } from './lifecycle.js';
import type { ParkRegistry } from './park.js';
import type { ChatPermissions } from './permissions.js';
import type { ChatTodos } from './todos.js';
import type { TurnOrigins } from './turnRequest.js';
import type { TurnRun } from './turnRun.js';

export interface RunLoopHost extends ChatHostCore {
  readonly turnControl: TurnControl<TurnRun>;
  readonly parks: Pick<ParkRegistry, 'settled' | 'admit' | 'endRetries'>;
  readonly permissions: Pick<ChatPermissions, 'hasPending'>;
  readonly turnOrigins: Pick<TurnOrigins, 'settle'>;
  readonly lifecycle: Pick<ChatLifecycle, 'clearAnsweredQuestion'>;
  readonly todos: Pick<ChatTodos, 'advance'>;
  readonly agentHooks: Pick<AgentResponseHooks, 'check'>;
  readonly goals: Pick<GoalRunner, 'evaluate'>;
  readonly delegates: Pick<Delegates, 'onTurnSettled'>;
  readonly browser: Pick<BrowserService, 'closeForChat'>;
  readonly failures: Pick<FailureHandler, 'handle'>;
  readonly durableTurns: DurableTurnConfig | undefined;
  readonly limitStallGraceMs: number | undefined;
  readonly checkAgentResponseHooks: boolean;
  handleEnvelope(run: TurnRun, env: SdkEnvelope): void;
  /** The run is over: forget it as in flight. */
  forgetRun(run: TurnRun): void;
  closeTurnInHistory(run: TurnRun, end: TurnEnd): void;
  persistPendingTurn(chatId: string): void;
  /** Keep what had streamed as the reply. */
  finalisePartialReply(run: TurnRun): void;
  stampTurnSummary(run: TurnRun): void;
  maybeGenerateTitle(chatId: string, prompt: string): void;
}

/**
 * Read the turn's stream to its end, settle the chat on a clean one, hand a
 * failure to the failure handler, and however it ended give the chat back.
 * Resolves with whether the turn completed.
 */
export async function runLoop(
  host: RunLoopHost,
  run: TurnRun,
  stream: () => AsyncIterable<SdkEnvelope>,
  subagent: boolean,
): Promise<boolean> {
  const { chatId, policy } = run;
  let sawResult = false;
  try {
    for await (const env of untilAborted(
      // A stream still open just after the result is the SDK process winding down, not more of the turn.
      endAfterResult(withLimitStall(stream(), host.limitStallGraceMs), (e) => e.type === 'result'),
      run.abort.signal,
      (e) => e.type === 'tool_result',
    )) {
      if (env.type === 'result' || env.type === 'error') sawResult = true;
      host.handleEnvelope(run, env);
      // A subagent's result is the end of its turn: waiting on the stream to close as well would
      // hang the parent's reply for as long as a command the agent detached keeps the pipes open.
      if (env.type === 'result' && subagent) break;
    }
    // A stated end (a stop, an interruption, a failure the host raised) is why the turn ended,
    // however the stream closed: the real SDK closes cleanly on an abort.
    if (host.turnControl.stated(chatId, run.track) !== undefined) {
      const ended = new Error('Request was aborted');
      ended.name = 'AbortError';
      throw ended;
    }
    // A stream that closes without the provider's final `result` (or an error it already
    // reported) was cut off mid-work, and takes the retry ladder like any dropped stream.
    if (!sawResult) {
      throw new Error('Model stream ended before the turn finished (no final result)');
    }
    run.naturalEnd = 'completed';
    if (policy.settlesChat) return settleChat(host, run);
    host.parks.endRetries(turnKey(chatId, run.track));
    return true;
  } catch (err) {
    const outcome = host.failures.handle(chatId, err, run);
    run.error = outcome.turnError;
    if (outcome.naturalEnd) run.naturalEnd = outcome.naturalEnd;
    return false;
    /* v8 ignore next -- coverage-v8 records a phantom always-0 branch at the try/catch->finally boundary; both the try's normal-return and this catch's return are exercised by tests, so this is an instrumentation artifact, not a reachable path. */
  } finally {
    host.forgetRun(run);
    // The end is recorded first, then the record that the turn is owed is dropped, then the
    // runner's directory goes: a kill before the end finds the directory and reads the turn from
    // the runner's record, where the other order left a finished turn open in the log.
    const end = host.turnControl.settle(chatId, run.naturalEnd, run.track);
    host.closeTurnInHistory(run, end);
    if (policy.durable) {
      host.persistPendingTurn(chatId);
      if (host.durableTurns) removeFinishedTurn(host.durableTurns, chatId, run.localId);
    }
    // A refusal has parked the chat again by now, and the resume line holds on that.
    if (policy.parks) host.parks.admit(chatId);
    // A turn cut off before its final `assistant` envelope keeps what had streamed as its reply.
    host.finalisePartialReply(run);
    if (policy.settlesChat) {
      if (!host.turnControl.sideTurnRunning(chatId)) host.browser.closeForChat(chatId);
      host.delegates.onTurnSettled(chatId);
    }
  }
}

/** The turn finished cleanly: the chat is back at rest, and whatever waits on a rested chat runs. */
function settleChat(host: RunLoopHost, run: TurnRun): boolean {
  const { chatId, policy } = run;
  const state = host.chatState.get(chatId);
  // A completed turn recovers an errored chat, including the stale reason a retried failure left.
  if (state && (state.status === 'errored' || host.metaStore.read(chatId)?.lastError)) {
    state.status = 'active';
    host.metaStore.update(chatId, (m) => {
      const { lastError: _drop, ...rest } = m;
      void _drop;
      return { ...rest, status: 'active', updatedAt: host.now() };
    });
  }
  // Left waiting on an approval, the chat is paused on the person, not finished: it settles to
  // idle once `permissions.respond` answers.
  if (host.permissions.hasPending(chatId)) {
    host.chatState.setActivity(chatId, 'awaiting-permission');
    if (policy.broadcast) host.emitState(chatId);
    return true;
  }
  if (policy.parks) host.parks.settled(chatId);
  // The drain is over, so this frame reports the whole drain ending (spec/09 § Whose turn it was).
  host.turnOrigins.settle(chatId);
  host.lifecycle.clearAnsweredQuestion(chatId);
  // The turn's closing words go on the state before the settling frame, which the server's doorbell fires on.
  host.stampTurnSummary(run);
  host.chatState.setActivity(chatId, 'idle');
  if (policy.broadcast) host.emitState(chatId);
  // A first title that failed every attempt cleared its guard; the settled turn is the next chance.
  host.maybeGenerateTitle(chatId, run.prompt);
  // Only once settled idle: the next todo, the response hooks and the goal check each start more work.
  host.todos.advance(chatId);
  if (host.checkAgentResponseHooks) host.agentHooks.check(chatId);
  host.goals.evaluate(chatId);
  return true;
}
