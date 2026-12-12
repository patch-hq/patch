import { endAfterResult } from '../endAfterResult.js';
import type { SdkEnvelope } from '../sdkBackend.js';
import { untilAborted } from '../untilAborted.js';
import { removeFinishedTurn } from '../durableTurn.js';
import { acknowledged } from '../providerAck.js';
import { TurnStoppedError } from '../turnStopped.js';
import type { ChatPart } from './context.js';
import type { TurnRun } from './turnRun.js';

export type RunLoopHost = ChatPart<
  | 'turnControl'
  | 'parks'
  | 'permissions'
  | 'turnOrigins'
  | 'lifecycle'
  | 'todos'
  | 'agentHooks'
  | 'goals'
  | 'delegates'
  | 'strays'
  | 'browser'
  | 'failures'
  | 'envelopes'
  | 'forgetRun'
  | 'closeTurnInHistory'
  | 'finalisePartialReply'
  | 'stampTurnSummary'
  | 'titles'
  | 'pump',
  'durableTurns' | 'checkAgentResponseHooks'
>;

/**
 * One turn's output, handled as it arrives. `finish` ends it: it settles the chat on a clean end,
 * hands a failure to the failure handler, and however it ended gives the chat back.
 */
export class TurnLoop {
  private sawResult = false;

  constructor(
    private readonly host: RunLoopHost,
    readonly run: TurnRun,
    /** The chat settles when the turn ends, rather than when the owner says everything has been worked through. */
    private readonly settlesAtEnd: boolean,
  ) {}

  /** Handle one envelope. A turn already ended on purpose reads nothing more. */
  feed(env: SdkEnvelope): void {
    const { host, run } = this;
    if (env.type === 'result' || env.type === 'error') this.sawResult = true;
    run.acknowledged ||= acknowledged([env]);
    host.envelopes.handle(run, env);
  }

  /** Resolves with whether the turn completed. */
  async finish(err?: unknown): Promise<boolean> {
    const { host, run } = this;
    const { chatId, policy } = run;
    try {
      if (err !== undefined) throw err;
      // A stated end (a stop, an interruption, a failure the host raised) is why the turn ended,
      // however the output closed: the real SDK closes cleanly on an abort.
      if (host.turnControl.stated(chatId, run.track) !== undefined) {
        const ended = new Error('Request was aborted');
        ended.name = 'AbortError';
        throw ended;
      }
      if (!this.sawResult) throw new TurnStoppedError();
      run.naturalEnd = 'completed';
      // The turn's closing words are on the state before any frame that reports the turn over.
      if (policy.settlesChat) host.stampTurnSummary(run);
      if (policy.settlesChat && this.settlesAtEnd) return settleChat(host, run);
      return true;
    } catch (caught) {
      const outcome = await host.failures.handle(chatId, caught, run);
      run.error = outcome.turnError;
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
        host.pump.persistPendingTurn(chatId);
        if (host.opts.durableTurns) removeFinishedTurn(host.opts.durableTurns, chatId, run.localId);
      }
      // A refusal has parked the chat again by now, and the resume line holds on that.
      if (policy.parks) host.parks.admit(chatId);
      // A turn cut off before its final `assistant` envelope keeps what had streamed as its reply.
      host.finalisePartialReply(run);
      if (policy.settlesChat && this.settlesAtEnd) chatAtRest(host, chatId);
    }
  }
}

/** The chat has nothing more running: what waited on its turns (the browser, a parent awaiting a subagent, stray processes) is told. */
export function chatAtRest(host: RunLoopHost, chatId: string): void {
  if (!host.turnControl.sideTurnRunning(chatId)) host.browser.closeForChat(chatId);
  host.delegates.onTurnSettled(chatId);
  host.strays.note(chatId);
}

/** Read a turn's stream to its end. Resolves with whether the turn completed. */
export async function runLoop(
  host: RunLoopHost,
  run: TurnRun,
  stream: () => AsyncIterable<SdkEnvelope>,
  subagent: boolean,
): Promise<boolean> {
  const loop = new TurnLoop(host, run, true);
  let failure: unknown;
  try {
    for await (const env of untilAborted(
      // A stream still open just after the result is the SDK process winding down, not more of the turn.
      endAfterResult(stream(), (e) => e.type === 'result'),
      run.abort.signal,
      (e) => e.type === 'tool_result',
    )) {
      loop.feed(env);
      // A subagent's result is the end of its turn: waiting on the stream to close as well would
      // hang the parent's reply for as long as a command the agent detached keeps the pipes open.
      if (env.type === 'result' && subagent) break;
    }
  } catch (err) {
    failure = err;
  }
  return await loop.finish(failure);
}

/** The turn finished cleanly: the chat is back at rest, and whatever waits on a rested chat runs. */
export function settleChat(host: RunLoopHost, run: TurnRun): boolean {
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
  host.chatState.setActivity(chatId, 'idle');
  if (policy.broadcast) host.emitState(chatId);
  // A first title that failed every attempt cleared its guard; the settled turn is the next chance.
  host.titles.generate(chatId, run.prompt);
  // Only once settled idle: the next todo and the response hooks each start more work.
  host.todos.advance(chatId);
  if (host.opts.checkAgentResponseHooks === true) host.agentHooks.check(chatId);
  return true;
}
