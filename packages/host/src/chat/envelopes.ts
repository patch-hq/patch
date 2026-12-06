import type {
  ChatErrorEvent,
  ChatMessageDeltaEvent,
  ChatMessageEvent,
  ChatProviderContextEvent,
  ChatToolCallEvent,
  ChatToolResultEvent,
} from '@patch/wire';
import type { SdkPermissionMode } from '../chatState.js';
import type { ChatLog } from '../chatLog.js';
import type { ChatFiles } from '../chatFiles.js';
import { assistantContextTokens, resultContextWindow } from '../contextUsage.js';
import type { ChatPermissionMode } from '../permissionMode.js';
import type { RepeatFailureGuard, RepeatTrip } from '../repeatFailureGuard.js';
import type { HostOptions } from '../hostOptions.js';
import { isModelOutput, type SdkEnvelope } from '../sdkBackend.js';
import type { CredentialRejections } from './credentialRejection.js';
import type { GoalJudgeInput } from './goalJudgeInput.js';
import type { ChatHostCore } from './hostCore.js';
import type { HostFacts } from './hostFacts.js';
import type { ParkRegistry } from './park.js';
import type { ChatPermissions } from './permissions.js';
import type { ChatTodos } from './todos.js';
import type { TurnRun } from './turnRun.js';
import type { AccountRoute } from './accountRoute.js';
import type { HarnessId } from '@patch/wire';

/** A side job an envelope sets off, beyond the events it becomes. */
export type EnvelopeEffect =
  | { k: 'toolStarted'; callId: string }
  | { k: 'toolEnded'; callId: string }
  | { k: 'hostFacts' }
  | { k: 'goalToolCall'; callId: string; args: unknown }
  | { k: 'goalToolResult'; result: NonNullable<SdkEnvelope['toolResult']> }
  | { k: 'repeatToolUse'; callId: string; name: string; args: unknown }
  | { k: 'repeatToolResult'; callId: string; isError: boolean }
  | { k: 'mirrorTodos'; name: string; args: unknown }
  | { k: 'enterPlan' }
  | { k: 'exitPlan' }
  | { k: 'editToolUse'; name: string; callId: string; args: Record<string, unknown> }
  | { k: 'editToolResult'; name: string; callId: string; isError: boolean };

type ToolUse = NonNullable<SdkEnvelope['tool']>;
type ToolResult = NonNullable<SdkEnvelope['toolResult']>;

/** What a tool call sets off, in the order it runs after its event is emitted. */
export function toolUseEffects(tool: ToolUse): EnvelopeEffect[] {
  return [
    { k: 'goalToolCall', callId: tool.callId, args: tool.args },
    { k: 'toolStarted', callId: tool.callId },
    { k: 'repeatToolUse', callId: tool.callId, name: tool.name, args: tool.args },
    { k: 'hostFacts' },
    { k: 'mirrorTodos', name: tool.name, args: tool.args },
    ...(tool.name === 'EnterPlanMode' ? [{ k: 'enterPlan' } as const] : []),
    {
      k: 'editToolUse',
      name: tool.name,
      callId: tool.callId,
      args: (tool.args ?? {}) as Record<string, unknown>,
    },
  ];
}

/** What a tool result sets off: the jobs that run before its event is emitted, and those after. */
export function toolResultEffects(result: ToolResult): {
  before: EnvelopeEffect[];
  after: EnvelopeEffect[];
} {
  const isError = result.isError === true;
  return {
    before: [
      { k: 'toolEnded', callId: result.callId },
      { k: 'hostFacts' },
      { k: 'goalToolResult', result },
      { k: 'editToolResult', name: result.name, callId: result.callId, isError },
    ],
    after: [
      { k: 'repeatToolResult', callId: result.callId, isError },
      ...(result.name === 'ExitPlanMode' && !isError ? [{ k: 'exitPlan' } as const] : []),
    ],
  };
}

/** What a Claude Code `result` message says the turn cost, for its `turn.end`. */
function resultUsage(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r['type'] !== 'result') return undefined;
  const usage = r['usage'];
  const out: Record<string, unknown> = {};
  if (typeof usage === 'object' && usage !== null) Object.assign(out, usage);
  if (typeof r['total_cost_usd'] === 'number') out['totalCostUsd'] = r['total_cost_usd'];
  if (typeof r['duration_ms'] === 'number') out['durationMs'] = r['duration_ms'];
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The Claude Code `uuid` a raw SDK message or transcript entry carries. */
function rawUuid(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const uuid = (raw as Record<string, unknown>)['uuid'];
  return typeof uuid === 'string' ? uuid : undefined;
}

export interface EnvelopeHost extends ChatHostCore {
  readonly chatLog: ChatLog;
  readonly parks: Pick<ParkRegistry, 'admit' | 'noteScopeReset'>;
  readonly permissions: Pick<ChatPermissions, 'raise'>;
  readonly permissionMode: Pick<ChatPermissionMode, 'automatic' | 'of'>;
  readonly accounts: Pick<AccountRoute, 'ranOn'>;
  readonly credentials: Pick<CredentialRejections, 'match' | 'emit'>;
  readonly goalJudge: Pick<GoalJudgeInput, 'noteToolCall' | 'noteToolResult'>;
  readonly repeatFailures: Pick<RepeatFailureGuard, 'onToolUse' | 'onToolResult'>;
  readonly todos: Pick<ChatTodos, 'mirrorWrite'>;
  readonly files: Pick<ChatFiles, 'noteEditToolUse' | 'noteEditToolResult'>;
  readonly hostFacts: Pick<HostFacts, 'emit'>;
  readonly onRateLimit: HostOptions['onRateLimit'];
  harnessOf(chatId: string): HarnessId;
  stopRepeatingChat(chatId: string, loop: RepeatTrip): void;
}

/** Turns what the harness streams into the chat's events, and runs the side jobs each envelope sets off. */
export class EnvelopeHandler {
  /** The API model id behind each chat's latest context reading, to match the result's window. */
  private readonly contextModel = new Map<string, string>();
  /** Claude Code uuids of synthetic replies already shown, per chat. */
  private readonly syntheticShown = new Map<string, Set<string>>();
  /** The mode to go back to when the agent leaves a plan it entered on its own. */
  private readonly planModeRestore = new Map<string, SdkPermissionMode>();

  constructor(private readonly host: EnvelopeHost) {}

  private apply(run: TurnRun, effects: EnvelopeEffect[]): void {
    const { host } = this;
    const { chatId } = run;
    for (const e of effects) {
      switch (e.k) {
        case 'toolStarted':
          run.toolsInFlight.set(e.callId, host.now());
          break;
        case 'toolEnded':
          run.toolsInFlight.delete(e.callId);
          break;
        case 'hostFacts':
          host.hostFacts.emit(chatId);
          break;
        case 'goalToolCall':
          host.goalJudge.noteToolCall(chatId, e.callId, e.args);
          break;
        case 'goalToolResult':
          host.goalJudge.noteToolResult(chatId, e.result);
          break;
        case 'repeatToolUse':
          host.repeatFailures.onToolUse(chatId, e.callId, e.name, e.args);
          break;
        case 'repeatToolResult': {
          const loop = host.repeatFailures.onToolResult(chatId, e.callId, e.isError);
          if (loop !== undefined) host.stopRepeatingChat(chatId, loop);
          break;
        }
        case 'mirrorTodos':
          host.todos.mirrorWrite(chatId, e.name, e.args);
          break;
        case 'enterPlan': {
          // The agent's own `EnterPlanMode` is an immediate SDK mode change, not an approval like `ExitPlanMode`: record it, or the composer keeps
          // showing the configured mode while the SDK gates every tool call. The mode to restore is kept only on a fresh entry.
          const configured = host.permissionMode.of(chatId);
          if (configured !== 'plan' && !this.planModeRestore.has(chatId)) {
            this.planModeRestore.set(chatId, configured);
          }
          host.permissionMode.automatic(chatId, 'plan');
          break;
        }
        case 'exitPlan': {
          // Hooked on the result: `ExitPlanMode` waits on the user's approval, so restoring on a denied result would announce a mode change that did not happen.
          const restore = this.planModeRestore.get(chatId);
          if (restore !== undefined) {
            this.planModeRestore.delete(chatId);
            host.permissionMode.automatic(chatId, restore);
          }
          break;
        }
        case 'editToolUse':
          host.files.noteEditToolUse(chatId, e.name, e.callId, e.args);
          break;
        case 'editToolResult':
          host.files.noteEditToolResult(chatId, e.name, e.callId, e.isError);
          break;
      }
    }
  }

  handle(run: TurnRun, env: SdkEnvelope): void {
    const { host } = this;
    const { chatId } = run;
    // Model output: the provider accepted the turn, so a released chat behind
    // it in the resume line may start (`drainResumeBacklog`).
    if (
      env.type === 'assistant' ||
      env.type === 'assistant_delta' ||
      env.type === 'tool_use' ||
      env.type === 'result'
    ) {
      host.parks.admit(chatId);
    }
    // The harness's own id for this message rides on every history record the
    // envelope produces (`logEmitted`), and only for as long as it is handled.
    const sessionForRef = env.sessionId ?? host.chatState.get(chatId)?.sessionId;
    if (env.nativeId !== undefined && sessionForRef) {
      run.ref = {
        harness: host.harnessOf(chatId),
        sessionId: sessionForRef,
        id: env.nativeId,
      };
    }
    try {
      this.translate(run, env);
    } finally {
      run.ref = undefined;
    }
    this.noteContext(chatId, env);
  }

  /**
   * Fold one envelope into the chat's context reading (spec/14 § Composer —
   * context ring; contextUsage.ts says where each half comes from). Emitted as
   * it moves, so the ring fills during a long turn, and written to meta when
   * the turn's result lands rather than on every request.
   */
  private noteContext(chatId: string, env: SdkEnvelope): void {
    const { host } = this;
    const s = host.chatState.get(chatId);
    if (!s) return;
    if (env.type === 'result') {
      if (!s.context) return;
      const windowTokens = resultContextWindow(env.raw, this.contextModel.get(chatId));
      if (windowTokens !== undefined) s.context = { ...s.context, windowTokens };
      const context = s.context;
      host.metaStore.update(chatId, (m) => ({ ...m, context }));
      host.emitState(chatId);
      return;
    }
    // A compaction boundary replaces the whole context: the reading from before
    // it is stale. Take the reported post-count, or clear the reading until the
    // next request reports a real one — never leave the pre-compaction figure up.
    if (env.compaction) {
      const { postTokens } = env.compaction;
      const windowTokens = s.context?.windowTokens;
      s.context =
        postTokens === undefined
          ? undefined
          : {
              usedTokens: postTokens,
              ...(windowTokens !== undefined ? { windowTokens } : {}),
              at: host.now(),
            };
      host.emitState(chatId);
      return;
    }
    const reading = assistantContextTokens(env.raw);
    if (!reading) return;
    // One message fans out into several envelopes carrying the same reading.
    if (s.context?.usedTokens === reading.tokens) return;
    // spec/04 § Goals — bar contents: each new reading is one real request's
    // worth of input tokens, so summing them while a goal is active approximates
    // its running spend. The evaluator's own one-shot calls run outside this
    // chat's session and never reach `noteContext`, so this counts only the
    // chat's own turns — the spend actually driving the goal forward.
    if (s.goal !== null && s.goalProgress) {
      s.goalProgress = {
        ...s.goalProgress,
        tokensSpent: s.goalProgress.tokensSpent + reading.tokens,
      };
    }
    // A different model has a different window: the old one no longer applies.
    const previousModel = this.contextModel.get(chatId);
    // Unknown on either side (a restart forgets the model) keeps the persisted window.
    const sameModel =
      reading.model === undefined || previousModel === undefined || reading.model === previousModel;
    if (reading.model !== undefined) this.contextModel.set(chatId, reading.model);
    const windowTokens = sameModel ? s.context?.windowTokens : undefined;
    s.context = {
      usedTokens: reading.tokens,
      ...(windowTokens !== undefined ? { windowTokens } : {}),
      at: host.now(),
    };
    host.emitState(chatId);
  }

  /**
   * Show a reply Claude Code wrote itself as a muted `synthetic` system line
   * (spec/02 § Per-turn process). It reaches the host one of two ways — over
   * the SDK stream, or only as an entry written to the session mirror (the
   * resume placeholder never streams) — and when both carry it, the uuid keeps
   * it to one line.
   */
  private emitSyntheticNotice(run: TurnRun, text: string, uuid: string | undefined): void {
    const { host } = this;
    const { chatId } = run;
    if (uuid !== undefined) {
      let shown = this.syntheticShown.get(chatId);
      if (!shown) {
        shown = new Set();
        this.syntheticShown.set(chatId, shown);
      }
      if (shown.has(uuid)) return;
      shown.add(uuid);
    }
    host.logger.warn(
      { chatId, text: text.slice(0, 200) },
      'synthetic assistant message shown as an agent notice — the CLI generated it, the model did not',
    );
    // Not pushed onto chat state: that list is the conversation as the agent
    // had it, and this line is not part of it.
    run.events.notice(text, { synthetic: true });
  }

  private translate(run: TurnRun, env: SdkEnvelope): void {
    const { host } = this;
    const { chatId } = run;
    if (env.sessionId) {
      const cur = host.chatState.get(chatId);
      if (cur && cur.sessionId !== env.sessionId) {
        // spec/04 § History — the chat moved onto a new harness session. Its
        // first, a fork's own, or one the harness rotated to on its own
        // (/clear, /compact).
        const { fork } = run;
        const previous = cur.sessionId;
        run.events.record(
          {
            k: 'session',
            harness: host.harnessOf(chatId),
            model: cur.model ?? null,
            sessionId: env.sessionId,
            reason: fork ? 'fork' : previous === undefined ? 'start' : 'rotate',
            ...(fork
              ? {
                  seed: {
                    throughNativeId: fork.throughNativeId,
                    ...(previous !== undefined ? { parentSessionId: previous } : {}),
                  },
                }
              : {}),
          },
          { sync: true },
        );
        cur.sessionId = env.sessionId;
        cur.sessionAccountId = host.accounts.ranOn.get(chatId);
        const sessionFromSeq =
          run.userMessageSeq ?? Math.max(0, host.chatLog.recordedHighWater(chatId));
        host.metaStore.update(chatId, (m) => ({
          // A session the provider moved to on its own was handed nothing, and
          // has not been told what it is missing.
          ...(previous !== undefined
            ? { ...m, sessionCarried: undefined, managerPromptNoted: undefined }
            : m),
          sessionId: env.sessionId,
          sessionFromSeq,
          sessionStartedAt: host.now(),
          ...(cur.sessionAccountId !== undefined ? { sessionAccountId: cur.sessionAccountId } : {}),
          // `sessionId` mirrors the active branch's session, so one captured here belongs to whichever track is active: without this a fork
          // would never learn its own.
          ...(m.branches && m.activeBranchId
            ? {
                branches: m.branches.map((b) =>
                  b.branchId === m.activeBranchId ? { ...b, sessionId: env.sessionId } : b,
                ),
              }
            : {}),
          updatedAt: host.now(),
        }));
      }
    }

    // A `permission` envelope is recognised by its field, whatever `type` says (some callers omit the type), so the path is never skipped.
    if (env.permission) {
      host.permissions.raise(chatId, env.permission);
      return;
    }

    // A `rateLimit` envelope carries no chat-visible content — report it
    // upstream and keep falling into the switch below, where the `system`
    // case's empty-content check no-ops it as normal.
    if (env.rateLimit) {
      host.onRateLimit?.(chatId, env.rateLimit.scope, env.rateLimit.window);
      // Track the most recent `resetsAt` per chat AND per scope so auto-resume
      // can pick the SOONEST relevant window. A 5-hour session limit resets
      // hours from now; using the 7-day week's resetsAt would park the retry
      // for days, which is Task 1's bug.
      if (env.rateLimit.window.resetsAt !== undefined) {
        host.parks.noteScopeReset(chatId, env.rateLimit.scope, env.rateLimit.window.resetsAt);
      }
    }

    // Claude Code landed this turn on `plan` itself (spec/02 § Permission mode's plan-mode exception): recorded as an ordinary mode change
    // rather than refused.
    if (env.permissionModeAutoDowngrade) {
      host.permissionMode.automatic(chatId, env.permissionModeAutoDowngrade.effective);
    }

    // Anything REAL this turn produced — genuine model output or a tool call.
    // Injected notices are neither, which is what makes "nothing real happened"
    // a usable signal about a turn that claims to have succeeded.
    if (env.type === 'tool_use' || isModelOutput(env.raw)) run.didSomething = true;

    // The model's thinking goes to the history log only; nothing renders it.
    if (env.thinking !== undefined) {
      run.events.record(
        { k: 'thinking', text: env.thinking },
        run.ref !== undefined ? { nativeRef: run.ref } : {},
      );
      return;
    }

    switch (env.type) {
      case 'assistant_delta': {
        // Live-only text for an in-flight reply. The first delta reserves the seq the final `chat.message` will carry; deltas go out as
        // transient `chat.message_delta` events (no seq, not replayed). Empty chunks never reserve one.
        if (!env.content || env.content.length === 0) return;
        let pending = run.pendingDelta;
        if (!pending) {
          pending = { seq: run.events.nextSeq(), text: '' };
          run.pendingDelta = pending;
          // The reply's record lands only when it finalises; hold its seq in
          // the history log now, so a restart mid-stream never reuses it.
          run.events.record({ k: 'seq.reserve' }, { seq: pending.seq });
        }
        pending.text += env.content;
        const ev: ChatMessageDeltaEvent = {
          type: 'chat.message_delta',
          chatId,
          messageSeq: pending.seq,
          delta: env.content,
        };
        run.events.emit(ev);
        return;
      }
      case 'assistant':
      case 'user':
      case 'system': {
        if (!env.content || env.content.length === 0) return;
        // A synthetic assistant message (`model: "<synthetic>"`, zero input tokens) is the CLI answering itself, e.g. "No response requested." after a turn
        // died on a usage limit. Shown as the reply, a turn that produced nothing looked like one that answered; it is re-emitted as a `system`
        // message flagged `synthetic` instead. A compaction notice arrives the same way and is exempted explicitly. `env.raw === undefined` is not
        // synthetic: it is a backend that carries no SDK message (the mock one), and dropping on an absent marker would delete every reply it produces.
        //
        // A compaction notice arrives the same way and IS worth showing, so it
        // is exempted explicitly rather than by reading the prose.
        //
        // `env.raw === undefined` is NOT synthetic — it is a backend that does
        // not carry the SDK message through at all (the mock one, every test
        // that uses it). Dropping on an absent marker would silently delete
        // every reply those produce, which is a far worse failure than the one
        // being fixed: the guard fires only on a message we can positively
        // identify as CLI-generated.
        if (
          env.type === 'assistant' &&
          !env.compaction &&
          env.raw !== undefined &&
          !isModelOutput(env.raw)
        ) {
          // A reserved delta seq would otherwise be stranded, and the next real
          // message would finalise into it.
          run.pendingDelta = undefined;
          this.emitSyntheticNotice(run, env.content, rawUuid(env.raw));
          return;
        }
        // A streamed reply finalises at the seq its deltas reserved: a new one would land after them and the surface would render the reply twice.
        const pending = env.type === 'assistant' ? run.pendingDelta : undefined;
        const seq = pending ? pending.seq : run.events.nextSeq();
        if (pending) run.pendingDelta = undefined;
        const role = env.type === 'system' ? 'system' : env.type;
        const ts = host.now();
        const ev: ChatMessageEvent = {
          type: 'chat.message',
          chatId,
          role,
          content: env.content,
          seq,
          createdAt: ts,
          // spec/02 § Context compression — a compaction boundary is a system
          // message that also carries its figures.
          ...(env.compaction ? { compaction: env.compaction } : {}),
        };
        host.chatState.pushMessage(chatId, { role, content: env.content, seq, ts });
        run.events.emit(ev);
        return;
      }
      case 'tool_use': {
        if (!env.tool) return;
        const ev: ChatToolCallEvent = {
          type: 'chat.tool_call',
          chatId,
          tool: env.tool.name,
          args: env.tool.args,
          callId: env.tool.callId,
          seq: run.events.nextSeq(),
          startedAt: Date.now(),
        };
        run.events.emit(ev);
        this.apply(run, toolUseEffects(env.tool));
        return;
      }
      case 'tool_result': {
        if (!env.toolResult) return;
        const { before, after } = toolResultEffects(env.toolResult);
        this.apply(run, before);
        const ev: ChatToolResultEvent = {
          type: 'chat.tool_result',
          chatId,
          tool: env.toolResult.name,
          callId: env.toolResult.callId,
          // Passed through unflattened: a tool such as `Read` on an image returns content blocks with an inline image, which the web surface
          // detects to render an `<img>` (see `ChatToolResultEvent.result` in `packages/wire/src/events.ts`).
          result: env.toolResult.result,
          ...(env.toolResult.isError !== undefined ? { isError: env.toolResult.isError } : {}),
          seq: run.events.nextSeq(),
        };
        run.events.emit(ev);
        this.apply(run, after);
        return;
      }
      case 'error': {
        const message = env.errorMessage ?? 'unknown sdk error';
        // A refused credential reaching us as an error envelope rather than a
        // throw is the same failure and gets the same report (the turn settles
        // idle on its own once the stream ends, so there is no activity to fix
        // here).
        if (host.credentials.match(chatId, message)) {
          host.credentials.emit(chatId, message, run.userMessageSeq);
          return;
        }
        const seq = run.events.nextSeq();
        const ev: ChatErrorEvent = {
          type: 'chat.error',
          chatId,
          error: { code: 'sdk_error', message },
          seq,
          // Lets the surface attach this failure to the turn's own message
          // (spec/12) instead of a standalone error row.
          ...(run.userMessageSeq !== undefined ? { causeSeq: run.userMessageSeq } : {}),
        };
        run.events.emit(ev);
        return;
      }
      case 'permission':
        // Permission envelopes are routed by the `env.permission` field check
        // above (before this switch). A `type:'permission'` with no permission
        // payload is a no-op.
        return;
      case 'result': {
        // A turn that reports success having produced no model output and no tool call did nothing, whatever the reason; this catches the shape of
        // failures nobody has seen yet. A warn, not a failure: a false positive would kill legitimate work (a turn that only compacted, an older CLI).
        //
        // A WARN, not a failure. A false positive would kill legitimate work — a
        // turn that only compacted, an older CLI that reports no usage — and the
        // job here is to make an unknown failure visible, not to guess at it.
        const usage = resultUsage(env.raw);
        if (usage !== undefined) run.usage = usage;
        const { didSomething } = run;
        run.didSomething = false;
        if (!didSomething) {
          host.logger.warn(
            { chatId, sessionId: env.sessionId ?? null },
            'turn settled having produced no model output and no tool call — it may have failed in a way patch does not recognise',
          );
        }
        return;
      }
      case 'provider_context': {
        // Claude Code's own attachment-shaped context. Collapsing to one row per `providerType` is a surface concern (`chatStore.ts`); the host emits every occurrence.
        if (!env.providerContext) return;
        const seq = run.events.nextSeq();
        const ev: ChatProviderContextEvent = {
          type: 'chat.provider_context',
          chatId,
          providerType: env.providerContext.providerType,
          label: env.providerContext.label,
          text: env.providerContext.text,
          seq,
        };
        run.events.emit(ev);
        return;
      }
    }
  }
}
