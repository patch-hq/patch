import type { RepeatTrip } from '../repeatFailureGuard.js';
import type {
  ChatErrorEvent,
  ChatMessageDeltaEvent,
  ChatMessageEvent,
  ChatProviderContextEvent,
} from '@patch/wire';
import type { SdkPermissionMode } from '../chatState.js';
import { assistantContextTokens, resultContextWindow } from '../contextUsage.js';
import { isModelOutput, type SdkEnvelope } from '../sdkBackend.js';
import type { ChatPart } from './context.js';
import type { TurnRun } from './turnRun.js';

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

export type EnvelopeHost = ChatPart<
  | 'accounts'
  | 'branches'
  | 'chatLog'
  | 'failures'
  | 'files'
  | 'goalJudge'
  | 'hostFacts'
  | 'parks'
  | 'permissionMode'
  | 'permissions'
  | 'repeatFailures'
  | 'todos'
  | 'chatEvents'
  | 'stopChat',
  'onRateLimit'
>;

/** Turns what the harness streams into the chat's events, and runs the side jobs each envelope sets off. */
export class EnvelopeHandler {
  /** The API model id behind each chat's latest context reading, to match the result's window. */
  private readonly contextModel = new Map<string, string>();
  /** Claude Code uuids of synthetic replies already shown, per chat. */
  private readonly syntheticShown = new Map<string, Set<string>>();
  /** The mode to go back to when the agent leaves a plan it entered on its own. */
  private readonly planModeRestore = new Map<string, SdkPermissionMode>();

  constructor(private readonly host: EnvelopeHost) {}

  handle(run: TurnRun, env: SdkEnvelope): void {
    const { host } = this;
    const { chatId } = run;
    // Model output means the provider accepted the turn: a released chat behind it in the resume line may start.
    if (
      run.policy.parks &&
      (env.type === 'assistant' ||
        env.type === 'assistant_delta' ||
        env.type === 'tool_use' ||
        env.type === 'result')
    ) {
      host.parks.admit(chatId);
    }
    // The harness's id for this message rides on every record the envelope produces, only while it is handled.
    const sessionForRef = env.sessionId ?? host.branches.sessionOf(chatId, run.track);
    if (env.nativeId !== undefined && sessionForRef) {
      run.ref = {
        harness: host.chatState.harnessOf(chatId),
        sessionId: sessionForRef,
        id: env.nativeId,
      };
    }
    try {
      this.translate(run, env);
    } finally {
      run.ref = undefined;
    }
    if (run.policy.settlesChat) this.noteContext(chatId, env);
  }

  /** Fold one envelope into the chat's context reading (spec/14 § Composer): emitted as it moves, written to meta when the result lands. */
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
    // A compaction replaces the whole context: take its post-count, or clear the stale reading.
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
    // While a goal is active the readings sum to its running spend (the evaluator's own calls never reach here).
    if (s.goal !== null && s.goalProgress) {
      s.goalProgress = {
        ...s.goalProgress,
        tokensSpent: s.goalProgress.tokensSpent + reading.tokens,
      };
    }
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

  /** A reply Claude Code wrote itself, shown once as a `synthetic` system line however many ways it reaches the host. */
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
    run.events.notice(text, { synthetic: true });
  }

  /** The chat's own turn lands in a session: the chat, and the active track it writes to, learn it. */
  private noteChatSession(run: TurnRun, sessionId: string): void {
    const { host } = this;
    const { chatId } = run;
    const cur = host.chatState.get(chatId);
    if (cur && cur.sessionId !== sessionId) {
      const { fork } = run;
      const previous = cur.sessionId;
      run.events.record(
        {
          k: 'session',
          harness: host.chatState.harnessOf(chatId),
          model: cur.model ?? null,
          sessionId,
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
      cur.sessionId = sessionId;
      cur.sessionAccountId = host.accounts.ranOn.get(chatId);
      const sessionFromSeq =
        run.userMessageSeq ?? Math.max(0, host.chatLog.recordedHighWater(chatId));
      host.metaStore.update(chatId, (m) => ({
        // A session the provider moved to itself was handed nothing.
        ...(previous !== undefined
          ? { ...m, sessionCarried: undefined, managerPromptNoted: undefined }
          : m),
        sessionId,
        sessionFromSeq,
        sessionStartedAt: host.now(),
        ...(cur.sessionAccountId !== undefined ? { sessionAccountId: cur.sessionAccountId } : {}),
        // `sessionId` mirrors the active branch's, so a fork learns its own.
        ...(m.branches && m.activeBranchId
          ? {
              branches: m.branches.map((b) =>
                b.branchId === m.activeBranchId ? { ...b, sessionId: sessionId } : b,
              ),
            }
          : {}),
        updatedAt: host.now(),
      }));
    }
  }

  /** What a tool call sets off in the chat around it: the goal's evidence, the repeat guard, todos, plan mode and the file browser. */
  private watchToolUse(chatId: string, tool: NonNullable<SdkEnvelope['tool']>): void {
    const { host } = this;
    host.goalJudge.noteToolCall(chatId, tool.callId, tool.args);
    host.repeatFailures.onToolUse(chatId, tool.callId, tool.name, tool.args);
    host.hostFacts.emit(chatId);
    host.todos.mirrorWrite(chatId, tool.name, tool.args);
    // The agent's own `EnterPlanMode` is an immediate SDK mode change, not an approval like `ExitPlanMode`: record it, or the composer
    // keeps showing the configured mode while the SDK gates every tool call. The mode to restore is kept only on a fresh entry.
    if (tool.name === 'EnterPlanMode') {
      const configured = host.permissionMode.of(chatId);
      if (configured !== 'plan' && !this.planModeRestore.has(chatId)) {
        this.planModeRestore.set(chatId, configured);
      }
      host.permissionMode.automatic(chatId, 'plan');
    }
    host.files.noteEditToolUse(
      chatId,
      tool.name,
      tool.callId,
      (tool.args ?? {}) as Record<string, unknown>,
    );
  }

  private translate(run: TurnRun, env: SdkEnvelope): void {
    const { host } = this;
    const { chatId } = run;
    if (env.sessionId) {
      if (run.track !== undefined) host.branches.noteSession(chatId, run.track, env.sessionId);
      else this.noteChatSession(run, env.sessionId);
    }

    // Recognised by its field, whatever `type` says.
    if (env.permission) {
      host.permissions.raise(chatId, env.permission, run.track);
      return;
    }

    // Carries no chat-visible content: reported, then falls through to the switch where it no-ops.
    if (env.rateLimit) {
      host.opts.onRateLimit?.(chatId, env.rateLimit.scope, env.rateLimit.window);
      // Auto-resume takes the soonest window: a 5-hour limit must not park the retry for the 7-day week's reset.
      if (env.rateLimit.window.resetsAt !== undefined) {
        host.parks.noteScopeReset(chatId, env.rateLimit.scope, env.rateLimit.window.resetsAt);
      }
    }

    // Claude Code landed this turn on `plan` itself: an ordinary mode change, not a refusal.
    if (env.permissionModeAutoDowngrade) {
      host.permissionMode.automatic(chatId, env.permissionModeAutoDowngrade.effective);
    }

    // Injected notices are not real output, which makes "nothing happened" a usable signal.
    if (env.type === 'tool_use' || isModelOutput(env.raw)) run.didSomething = true;

    if (env.thinking !== undefined) {
      run.events.record(
        { k: 'thinking', text: env.thinking },
        run.ref !== undefined ? { nativeRef: run.ref } : {},
      );
      return;
    }

    switch (env.type) {
      case 'assistant_delta': {
        // Deltas are transient: the first reserves the seq the final message will carry.
        if (!env.content || env.content.length === 0) return;
        let pending = run.pendingDelta;
        if (!pending) {
          pending = { seq: run.events.nextSeq(), text: '' };
          run.pendingDelta = pending;
          // Held in the history log now so a restart mid-stream never reuses it.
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
        // A synthetic assistant message is the CLI answering itself ("No response requested." after a usage limit): shown as a notice, not
        // a reply. Only a message positively identified as CLI-generated: an absent `raw` (the mock backend) is a real reply.
        if (
          env.type === 'assistant' &&
          !env.compaction &&
          env.raw !== undefined &&
          !isModelOutput(env.raw)
        ) {
          // A seq reserved by a delta would otherwise be finalised into by the next real message.
          run.pendingDelta = undefined;
          this.emitSyntheticNotice(run, env.content, rawUuid(env.raw));
          return;
        }
        // A streamed reply finalises at the seq its deltas reserved, or the surface renders it twice.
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
          ...(env.compaction ? { compaction: env.compaction } : {}),
        };
        if (run.policy.settlesChat) {
          host.chatState.pushMessage(chatId, { role, content: env.content, seq, ts });
        }
        run.events.emit(ev);
        return;
      }
      case 'tool_use': {
        const { tool } = env;
        if (!tool) return;
        run.events.emit({
          type: 'chat.tool_call',
          chatId,
          tool: tool.name,
          args: tool.args,
          callId: tool.callId,
          seq: run.events.nextSeq(),
          startedAt: Date.now(),
        });
        run.toolsInFlight.set(tool.callId, host.now());
        if (run.policy.settlesChat) this.watchToolUse(chatId, tool);
        return;
      }
      case 'tool_result': {
        const { toolResult: r } = env;
        if (!r) return;
        const isError = r.isError === true;
        run.toolsInFlight.delete(r.callId);
        const ownTurn = run.policy.settlesChat;
        if (ownTurn) {
          host.hostFacts.emit(chatId);
          host.goalJudge.noteToolResult(chatId, r);
          host.files.noteEditToolResult(chatId, r.name, r.callId, isError);
        }
        run.events.emit({
          type: 'chat.tool_result',
          chatId,
          tool: r.name,
          callId: r.callId,
          // Unflattened: a `Read` on an image returns content blocks the web surface renders as an `<img>`.
          result: r.result,
          ...(r.isError !== undefined ? { isError: r.isError } : {}),
          seq: run.events.nextSeq(),
        });
        if (!ownTurn) return;
        const loop = host.repeatFailures.onToolResult(chatId, r.callId, isError);
        if (loop !== undefined) this.stopRepeating(chatId, loop);
        // `ExitPlanMode` waits on the user's approval, so restoring on a denied result would announce a mode change that did not happen.
        const restore =
          r.name === 'ExitPlanMode' && !isError ? this.planModeRestore.get(chatId) : undefined;
        if (restore !== undefined) {
          this.planModeRestore.delete(chatId);
          host.permissionMode.automatic(chatId, restore);
        }
        return;
      }
      case 'error': {
        const message = env.errorMessage ?? 'unknown sdk error';
        // A refused credential arriving as an error envelope is the same failure as a thrown one.
        if (host.failures.credentialRejection(chatId, message)) {
          host.failures.reportCredentialRejection(chatId, message, run.userMessageSeq);
          return;
        }
        const seq = run.events.nextSeq();
        const ev: ChatErrorEvent = {
          type: 'chat.error',
          chatId,
          error: { code: 'sdk_error', message },
          seq,
          ...(run.userMessageSeq !== undefined ? { causeSeq: run.userMessageSeq } : {}),
        };
        run.events.emit(ev);
        return;
      }
      case 'permission':
        // Routed by the `env.permission` check above.
        return;
      case 'result': {
        // A warn, not a failure: a turn that only compacted, or an older CLI, legitimately does nothing, and the aim is to make unknown failures visible.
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

  /**
   * An agent re-ran the same failing tool call until the guard tripped: end the
   * turn and tell the user, rather than let it hammer on (a blocked CLI can
   * raise an OS permission dialog on every attempt).
   */
  private stopRepeating(chatId: string, loop: RepeatTrip): void {
    this.host.logger.error(
      { chatId, ...loop },
      'agent repeated the same failing tool call; stopping',
    );
    this.host.chatEvents.emit({
      type: 'notify',
      chatId,
      message: `Stopped: the agent ran the same failing ${loop.tool} call ${loop.count} times (${loop.summary})`,
      priority: 'urgent',
    });
    void this.host
      .stopChat(chatId, 'other')
      .catch((err: unknown) =>
        this.host.chatEvents.backgroundFailure(chatId, 'stopping a repeating chat failed', err),
      );
  }
}
