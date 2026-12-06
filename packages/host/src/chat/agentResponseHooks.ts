import { randomUUID } from 'node:crypto';
import { isReservedSpecialThread, type HookAgentResponseOutcomeEvent } from '@patch/wire';
import type { SendInputOptions } from '../sendOptions.js';
import type { HookAdviceNote } from '../chatState.js';
import { noteBlock } from '../notes.js';
import type { ChatHostCore } from './hostCore.js';
import type { ChatLifecycle } from './lifecycle.js';

/** After this many consecutive `block` resubmits the chat is surfaced instead, so a hook cannot loop for ever. */
const BLOCK_LOOP_LIMIT = 3;
const BLOCK_PREFIX = '[hook: blocked]';

export interface AgentResponseHooksHost extends ChatHostCore {
  readonly lifecycle: Pick<ChatLifecycle, 'declareStatus'>;
  readonly hostId: string;
  sendInput(req: SendInputOptions): Promise<void>;
}

/**
 * Hooks on the agent's response (spec/20-hooks.md): at every settle the server is asked which hooks
 * match; a `block` resubmits, an `advise` or a failed hook rides with the chat's next turn.
 */
export class AgentResponseHooks {
  private readonly toolTally = new Map<string, Map<string, number>>();

  constructor(private readonly host: AgentResponseHooksHost) {}

  noteToolCall(chatId: string, tool: string): void {
    let tally = this.toolTally.get(chatId);
    if (!tally) {
      tally = new Map();
      this.toolTally.set(chatId, tally);
    }
    tally.set(tool, (tally.get(tool) ?? 0) + 1);
  }

  /** At turn settle: ask the server which hooks match. Fire-and-forget; the turn has already settled. */
  check(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state) return;
    // A settle that was itself a `block` resubmit keeps the loop-guard count.
    const wasResubmit = state.turnWasHookResubmit;
    state.turnWasHookResubmit = false;
    if (!wasResubmit) state.consecutiveHookBlocks = 0;
    const reply = [...state.lastMessages].reverse().find((m) => m.role === 'assistant')?.content;
    const tally = this.toolTally.get(chatId);
    this.toolTally.delete(chatId);
    const checkId = randomUUID();
    state.pendingAgentResponseCheckId = checkId;
    this.host.events.emit({
      type: 'hook.agent_response_check_request',
      hostId: this.host.hostId,
      chatId,
      checkId,
      folder: state.folder,
      specialThread: isReservedSpecialThread(chatId),
      reply: reply ?? '',
      toolCallsSummary:
        !tally || tally.size === 0
          ? 'No tool calls'
          : [...tally].map(([tool, n]) => `${tool} ×${n}`).join(', '),
    });
  }

  /** The server's answer: each matching hook's own result. A `block` wins over an `advise`. */
  handleOutcome(event: HookAgentResponseOutcomeEvent): void {
    const state = this.host.chatState.get(event.chatId);
    if (!state) return;
    // A slow answer to a check a newer settle has superseded.
    if (state.pendingAgentResponseCheckId !== event.checkId) return;
    state.pendingAgentResponseCheckId = null;

    // A failed hook is never resubmitted (nothing to redo) but must not be silent: it rides with the next turn.
    for (const r of event.results) {
      if (r.status === 'ok') continue;
      this.host.logger.warn(
        { chatId: event.chatId, hookId: r.hookId, hookName: r.hookName, error: r.error },
        'agent_response hook failed or timed out — not resubmitted',
      );
      state.pendingHookAdvice.push({
        hookId: r.hookId,
        hookName: r.hookName,
        analysis: r.error ?? 'failed with no reason given',
        failed: true,
      });
    }

    const blocking = event.results.filter((r) => r.status === 'ok' && r.decision === 'block');
    if (blocking.length === 0) {
      for (const a of event.results.filter((r) => r.status === 'ok' && r.decision === 'advise')) {
        state.pendingHookAdvice.push({
          hookId: a.hookId,
          hookName: a.hookName,
          analysis: a.analysis ?? '',
          ...(a.suggestion !== undefined ? { suggestion: a.suggestion } : {}),
        });
      }
      return;
    }

    if (state.consecutiveHookBlocks >= BLOCK_LOOP_LIMIT) {
      const summary = blocking
        .map((b) => `"${b.hookName}": ${b.analysis ?? ''}`)
        .join(' · ')
        .slice(0, 300);
      state.consecutiveHookBlocks = 0;
      void this.host.lifecycle
        .declareStatus(event.chatId, 'report', summary)
        .catch((err: unknown) =>
          this.host.events.backgroundFailure(
            event.chatId,
            'hook loop guard: declareStatus failed',
            err,
          ),
        );
      this.host.logger.warn(
        { chatId: event.chatId, limit: BLOCK_LOOP_LIMIT },
        'agent_response hook block loop guard tripped; chat surfaced instead of resubmitted',
      );
      return;
    }

    state.consecutiveHookBlocks += 1;
    state.turnWasHookResubmit = true;
    void this.host
      .sendInput({
        chatId: event.chatId,
        message: buildBlockMessage(blocking),
        localId: randomUUID(),
        origin: 'machine',
        hookTrigger: { hooks: blocking.map((b) => ({ hookId: b.hookId, hookName: b.hookName })) },
      })
      .catch((err: unknown) =>
        this.host.events.backgroundFailure(event.chatId, 'hook block resubmit failed to send', err),
      );
  }
}

/** Deferred hook notes, formatted as a visible note on whichever turn carries them. */
export function buildHookAdviceBlock(notes: HookAdviceNote[]): string {
  const lines = notes.map((n) => {
    if (n.failed) return `"${n.hookName}" failed to run: ${n.analysis}`;
    const suggestion = n.suggestion !== undefined ? `\nSuggestion: ${n.suggestion}` : '';
    return `"${n.hookName}": ${n.analysis}${suggestion}`;
  });
  const failed = notes.some((n) => n.failed);
  const intro = failed
    ? 'One or more agent_response hooks could not be run on your last reply (never resubmitted — nothing to redo):'
    : 'One or more agent_response hooks advised on your last reply (they did not block it):';
  return noteBlock(failed ? 'Hook failed' : 'Hook advice', `${intro}\n\n${lines.join('\n\n')}`);
}

function buildBlockMessage(
  results: Array<{ hookName: string; analysis?: string; suggestion?: string }>,
): string {
  const lines = results.map((r) => {
    const suggestion = r.suggestion !== undefined ? `\nSuggestion: ${r.suggestion}` : '';
    return `"${r.hookName}": ${r.analysis ?? '(no analysis given)'}${suggestion}`;
  });
  return `${BLOCK_PREFIX}\n${lines.join('\n\n')}`;
}
