// Dispatches a check to every matching hook, in parallel, and aggregates the
// results (spec/20-hooks.md § Checking a message, § On the agent's
// response). Shared by both `when` values — `check` (user_message) and
// `checkAgentResponse` (agent_response) differ only in which hooks they
// match against; running one and aggregating is identical either way.
//
// Each matching hook is sent to the CHAT'S OWN host as a `hook.check_request`
// (spec/03-wire-protocol.md § Hooks) and awaited up to that hook's own
// `timeoutMs`. An offline host fails every hook addressed to it immediately
// — this is a synchronous per-check dispatch, not a persistent fire, so there
// is nothing to buffer for later (unlike a job's action; `../jobs/dispatcher.ts`).

import type { RefuseAway } from '../host-away-refusal.js';
import type { Logger } from 'pino';
import type {
  HookAgentResponseCheckRequestEvent,
  HookCheckRequestEvent,
  WireEvent,
} from '@patch/wire';
import type { HostAsks } from '../host-asks.js';
import type { HostLink } from '../host-link.js';
import { hookMatches } from './gate.js';
import {
  aggregateHookDecision,
  type Hook,
  type HookCheckContext,
  type HookRunResult,
  type HookWhen,
  type HooksInterface,
} from './types.js';

const HOOK_CHECK_SURFACE_ID = 'hooks-check';

export interface HookRunnerOptions {
  hooks: HooksInterface;
  hostLink: HostLink;
  hostAsks: HostAsks;
  refuseAway: RefuseAway;
  logger: Logger;
  nowMs?: () => number;
}

export interface HookCheckResult {
  decision: 'pass' | 'advise' | 'block';
  results: HookRunResult[];
}

export class HookRunner {
  private readonly hooks: HooksInterface;
  private readonly hostLink: HostLink;
  private readonly hostAsks: HostAsks;
  private readonly refuseAway: RefuseAway;
  private readonly logger: Logger;
  private readonly nowMs: () => number;

  constructor(opts: HookRunnerOptions) {
    this.hooks = opts.hooks;
    this.hostLink = opts.hostLink;
    this.hostAsks = opts.hostAsks;
    this.refuseAway = opts.refuseAway;
    this.logger = opts.logger;
    this.nowMs = opts.nowMs ?? ((): number => Date.now());
    this.hostLink.onEvent((event: WireEvent, fromHostId) => {
      if (event.type === 'hook.agent_response_check_request' && fromHostId !== null) {
        void this.handleAgentResponseCheckRequest(event, fromHostId);
      }
    });
  }

  /**
   * spec/20-hooks.md § On the agent's response — the host kicks this off
   * once a turn settles (it has the reply text and tool summary without a
   * round trip); this resolves matching hooks and dispatches each to the host
   * that sent the request (`hostId`, from its socket) via the ordinary `hook.check_request`/`hook.check_result`
   * pair, then reports every result back in one `hook.agent_response_outcome`
   * — the host, not the server, decides what a result means for the chat.
   */
  private async handleAgentResponseCheckRequest(
    event: HookAgentResponseCheckRequestEvent,
    hostId: string,
  ): Promise<void> {
    try {
      const results = await this.checkAgentResponse({
        message: event.reply,
        chatId: event.chatId,
        folder: event.folder,
        hostId,
        specialThread: event.specialThread,
        toolCallsSummary: event.toolCallsSummary,
      });
      this.hostLink.sendTo(hostId, HOOK_CHECK_SURFACE_ID, {
        type: 'hook.agent_response_outcome',
        hostId,
        chatId: event.chatId,
        checkId: event.checkId,
        results,
      });
    } catch (err) {
      this.logger.error(
        { chatId: event.chatId, checkId: event.checkId, err },
        'hook: agent_response check request failed to resolve',
      );
    }
  }

  /** Every enabled hook of `when` whose gate (incl. filter) matches `ctx`. */
  async matchingHooks(ctx: HookCheckContext, when: HookWhen = 'user_message'): Promise<Hook[]> {
    const now = this.nowMs();
    const candidates = this.hooks.list().filter((h) => h.when === when);
    const matches: Hook[] = [];
    for (const hook of candidates) {
      const ok = await hookMatches(hook, ctx, now, (err) => {
        this.logger.warn(
          { hookId: hook.id, err: err.message },
          'hook: filter failed to evaluate, treating as no match',
        );
      });
      if (ok) matches.push(hook);
    }
    return matches;
  }

  async check(ctx: HookCheckContext): Promise<HookCheckResult> {
    const matches = await this.matchingHooks(ctx, 'user_message');
    if (matches.length === 0) return { decision: 'pass', results: [] };
    const results = await Promise.all(matches.map((hook) => this.runOne(hook, ctx)));
    return { decision: aggregateHookDecision(results), results };
  }

  /**
   * spec/20-hooks.md § On the agent's response. Returns every matching
   * hook's own result — unlike `check`, the CALLER decides what each result
   * means (a host resubmit, a deferred advise, a failure notice), since
   * `aggregateHookDecision`'s "a failed hook holds the message like a block"
   * rule is specific to `user_message` (nothing is being sent yet, so holding
   * it is free); an `agent_response` turn has already happened, so a broken
   * hook must not force a redo it never earned.
   */
  async checkAgentResponse(ctx: HookCheckContext): Promise<HookRunResult[]> {
    const matches = await this.matchingHooks(ctx, 'agent_response');
    if (matches.length === 0) return [];
    return Promise.all(matches.map((hook) => this.runOne(hook, ctx)));
  }

  private async runOne(hook: Hook, ctx: HookCheckContext): Promise<HookRunResult> {
    const startedAt = this.nowMs();
    const base = { hookId: hook.id, hookName: hook.name };
    let asked;
    try {
      asked = await this.hostAsks.ask({
        peerId: ctx.hostId,
        surfaceId: HOOK_CHECK_SURFACE_ID,
        timeoutMs: hook.timeoutMs,
        frame: (requestId): HookCheckRequestEvent => ({
          type: 'hook.check_request',
          hostId: ctx.hostId,
          requestId,
          hookId: hook.id,
          kind: hook.kind,
          ...(hook.script !== undefined ? { script: hook.script } : {}),
          ...(hook.prompt !== undefined ? { prompt: hook.prompt } : {}),
          timeoutMs: hook.timeoutMs,
          context: {
            message: ctx.message,
            // Only a prompt hook can look at an image; a script's stdin is text.
            ...(ctx.images !== undefined && hook.kind === 'prompt' ? { images: ctx.images } : {}),
            chatId: ctx.chatId,
            folder: ctx.folder,
            hostId: ctx.hostId,
            specialThread: ctx.specialThread,
            ...(ctx.toolCallsSummary !== undefined
              ? { toolCallsSummary: ctx.toolCallsSummary }
              : {}),
          },
        }),
      });
    } catch (err) {
      return {
        ...base,
        status: 'failed',
        error: `could not reach ${ctx.hostId}: ${(err as Error).message}`,
        durationMs: this.nowMs() - startedAt,
      };
    }
    if (asked.kind === 'offline') {
      return {
        ...base,
        status: 'failed',
        error: this.refuseAway(ctx.hostId).message,
        durationMs: 0,
      };
    }
    if (asked.kind === 'timeout') {
      return { ...base, status: 'timeout', durationMs: this.nowMs() - startedAt };
    }
    const ev = asked.answer;
    if (ev.status !== 'ok') {
      return {
        ...base,
        status: ev.status,
        error: ev.error ?? 'hook failed',
        durationMs: ev.durationMs,
      };
    }
    return {
      ...base,
      status: 'ok',
      decision: ev.decision,
      ...(ev.analysis !== undefined ? { analysis: ev.analysis } : {}),
      ...(ev.suggestion !== undefined ? { suggestion: ev.suggestion } : {}),
      durationMs: ev.durationMs,
    };
  }
}
