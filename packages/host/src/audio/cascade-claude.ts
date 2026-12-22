// The text model of a Local voice agent call that runs on the account's Claude
// subscriptions (spec/07 § The voice agent): the way Patch's own chats run, so it
// follows the account order, limits and switching (spec/10 § Choosing an account),
// with no API key. One Claude Code query per model round, through the host's
// account gate; the reply streams out as it is written, and the voice's tools are
// offered to the model and handed back to the cascade to run.
//
// NO FALLBACK: no account able to run it, or a query that fails, is thrown in the
// words it came with. Once words have streamed a failure ends the call's reply
// rather than moving to another account, which would speak the reply twice.

import { PROMPT_CATALOGUE } from '@patch/wire';
import { prompts, type PromptStore } from '../promptStore.js';
import type { RunOnAccountWithCredit } from '../accounts/oneShots.js';
import type { VoiceTurnBackend } from '../sdkBackend.js';
import { sdkCredential } from '../providers/claude/env.js';
import {
  CascadeModelError,
  type CascadeModel,
  type ChatMessage,
  type ModelEvent,
} from './cascade-model.js';

export interface ClaudeSubscriptionModelOptions {
  model: string;
  backend: VoiceTurnBackend;
  /** The host's account gate for one-shot work: account order, credit and switching. */
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** A folder Claude Code runs in; nothing is read or written there. */
  cwd: string;
}

/** What every round is told after the call's own instructions: kept in the system prompt so it never moves. */
export const REPLY_AS_YOU = PROMPT_CATALOGUE.get('voice.cascade.reply-as-you').default;

/**
 * The conversation as the one user message a round answers (Claude Code takes
 * a prompt, not a message list), one part per line. Each round's parts start
 * with the last round's, unchanged, so the provider's prompt cache reads them
 * back rather than reading the whole conversation again.
 */
export function conversationPrompt(
  messages: ChatMessage[],
  store: PromptStore = prompts,
): { system: string; parts: string[] } {
  const system: string[] = [];
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === 'system') system.push(m.content);
    else if (m.role === 'user') lines.push(`User: ${m.content}`);
    else if (m.role === 'tool') lines.push(`Tool result (${m.tool_call_id}): ${m.content}`);
    else if (m.role === 'assistant') {
      if (m.content) lines.push(`You: ${m.content}`);
      for (const c of m.tool_calls ?? []) {
        lines.push(`You called ${c.function.name} (${c.id}) with ${c.function.arguments}`);
      }
    }
  }
  return {
    system: [...system, store.text('voice.cascade.reply-as-you')].join('\n\n'),
    parts: lines.length > 0 ? lines : ['(The call has just started.)'],
  };
}

/** A round's events handed from the account gate's callback to the consumer, in order. */
class Relay<T> {
  private items: Array<{ value: T } | { error: unknown } | { done: true }> = [];
  private wake: (() => void) | undefined;
  push(value: T): void {
    this.put({ value });
  }
  fail(error: unknown): void {
    this.put({ error });
  }
  end(): void {
    this.put({ done: true });
  }
  private put(item: { value: T } | { error: unknown } | { done: true }): void {
    this.items.push(item);
    this.wake?.();
  }
  async *drain(): AsyncGenerator<T> {
    for (;;) {
      const item = this.items.shift();
      if (item === undefined) {
        await new Promise<void>((r) => (this.wake = r));
        continue;
      }
      if ('error' in item) throw item.error;
      if ('done' in item) return;
      yield item.value;
    }
  }
}

const NO_ACCOUNT =
  'No Claude subscription account is available to run the voice agent (API-key and Bedrock accounts are never used). Sign one in under Settings → Providers, or choose another Thinking model.';

export function claudeSubscriptionModel(opts: ClaudeSubscriptionModelOptions): CascadeModel {
  return {
    async *stream(req) {
      const { system, parts } = conversationPrompt(req.messages);
      const relay = new Relay<ModelEvent>();
      let spoke = false;
      const run = opts
        .runOnAccountWithCredit(
          'voice agent',
          async (accessToken, bedrock) => {
            const attempt = new AbortController();
            const onAbort = (): void => attempt.abort();
            req.signal.addEventListener('abort', onAbort, { once: true });
            try {
              for await (const ev of opts.backend.voiceTurn({
                parts,
                systemPrompt: system,
                model: opts.model,
                effort: 'low',
                tools: req.tools,
                cwd: opts.cwd,
                abortController: attempt,
                ...sdkCredential({ accessToken, bedrock }),
              })) {
                if (ev.type === 'text') {
                  spoke = true;
                  relay.push(ev);
                } else if (ev.type === 'tool_calls') {
                  spoke = true;
                  relay.push(ev);
                } else {
                  relay.push({
                    type: 'usage',
                    tokens: {
                      textIn: ev.tokens.input + ev.tokens.cacheWrite,
                      audioIn: 0,
                      imageIn: 0,
                      cachedIn: ev.tokens.cacheRead,
                      textOut: ev.tokens.output,
                      audioOut: 0,
                    },
                  });
                }
              }
            } catch (err) {
              // Words already spoken: another account would say the reply again from the start.
              if (spoke) {
                throw new CascadeModelError(
                  `Claude stopped part-way through a reply: ${(err as Error).message}`,
                  { cause: err },
                );
              }
              throw err;
            } finally {
              req.signal.removeEventListener('abort', onAbort);
            }
          },
          { subscriptionOnly: true },
        )
        .then((ran) => {
          if (ran === null) throw new CascadeModelError(NO_ACCOUNT);
        })
        .then(
          () => relay.end(),
          (err: unknown) => relay.fail(err),
        );
      try {
        yield* relay.drain();
      } finally {
        await run;
      }
    },
  };
}
