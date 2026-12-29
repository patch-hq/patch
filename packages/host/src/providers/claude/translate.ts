import { taskNotificationSummary } from '@patch/wire';
import { compactionFromSdkMetadata, compactionSummaryLine } from '../../compaction.js';
import { translateAttachment } from '../../history.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).

import { SdkEnvelope } from '../../sdkBackend.js';

import { toEpochMs } from './limits.js';

/**
 * The plain text of a user message, whether the SDK delivers it as a bare
 * string or as text content blocks. Non-text blocks (tool results) contribute
 * nothing — they are not prose the chat should show.
 */
function userMessageText(msg: Record<string, unknown>): string {
  const message = msg['message'];
  if (typeof message !== 'object' || message === null) return '';
  const content = (message as Record<string, unknown>)['content'];
  if (typeof content === 'string') return content;
  return textBlocks(content).join('');
}

function textBlocks(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) => {
    if (typeof block !== 'object' || block === null) return [];
    const b = block as Record<string, unknown>;
    return b['type'] === 'text' && typeof b['text'] === 'string' ? [b['text']] : [];
  });
}

// Best-effort translation. The wire layer downstream is permissive about
// `unknown` content — we just shape the envelope(s).
//
// Returns an ARRAY: real Claude Code packs a message's blocks into one
// `content` array, so a single assistant SDK message can carry narration text
// AND one or more `tool_use` blocks, and a follow-up user message carries the
// `tool_result` blocks. Each block becomes its own envelope (mirroring
// history.ts's `jsonlLineToWire`, which does the same walk for REPLAY) so a
// live turn's tool calls reach the wire as `chat.tool_call`/`chat.tool_result`
// events as they happen, instead of only being recoverable retroactively on
// reconnect/replay.
//
// `toolNames` mirrors history.ts's `jsonlLineToWire` param: a tool_result
// block never carries its own name (only `tool_use_id`), so the name has to
// come from the `tool_use` block seen earlier in the SAME live stream.
// Callers walking a whole run (oneShotRun/persistentRun) thread ONE map
// across every message so a result can see a call from an earlier message;
// omitted (fresh map per call) falls back to the literal `'tool'` placeholder
// when truly unmatched — same convention as the replay path.
/** What the Claude runtime substitutes for a tool result it never received. */
export const LOST_TOOL_RESULT = '[Tool result missing due to internal error]';

/** How the runtime tells the model that a call was stopped after it had started. */
const REJECTED = "The user doesn't want to proceed with this tool use.";
const STOPPED_WHILE_RUNNING = 'this call was stopped while running, not refused before it ran.';

/** What the chat says in place of a result the runtime wrote for the model, not the tool. */
function runtimeResult(content: unknown): { text: string; lost: boolean } | undefined {
  const texts = typeof content === 'string' ? [content] : textBlocks(content);
  if (texts.some((t) => t.trim() === LOST_TOOL_RESULT)) {
    return {
      text: `${LOST_TOOL_RESULT} The call may have run; check its effect before repeating it.`,
      lost: true,
    };
  }
  if (texts.some((t) => t.startsWith(REJECTED) && t.includes(STOPPED_WHILE_RUNNING))) {
    return { text: 'Stopped while running. It may have partly finished.', lost: false };
  }
  return undefined;
}

export function translateSdkMessage(
  msg: unknown,
  toolNames: Map<string, string> = new Map(),
): SdkEnvelope[] {
  if (typeof msg !== 'object' || msg === null) {
    return [{ type: 'system', raw: msg }];
  }
  const m = msg as Record<string, unknown>;
  const type = m['type'];
  if (type === 'stream_event') {
    // SDKPartialAssistantMessage — a raw Anthropic streaming event. We only
    // care about text deltas (`content_block_delta` → `text_delta`); every
    // other partial (message_start, content_block_start for tool_use,
    // message_delta usage, ping, etc.) carries no chat-visible text and is
    // mapped to a no-content `system` envelope the host ignores. The
    // turn's COMPLETE text still arrives as the final `assistant` message,
    // and its tool_use blocks arrive as their own final `assistant` message.
    const event = m['event'];
    if (typeof event === 'object' && event !== null) {
      const e = event as Record<string, unknown>;
      if (e['type'] === 'content_block_delta') {
        const delta = e['delta'];
        if (typeof delta === 'object' && delta !== null) {
          const d = delta as Record<string, unknown>;
          if (d['type'] === 'text_delta' && typeof d['text'] === 'string') {
            return [{ type: 'assistant_delta', content: d['text'], raw: msg }];
          }
        }
      }
    }
    return [{ type: 'system', raw: msg }];
  }
  // Claude Code's own id for the message, on every envelope made from it.
  const nativeId = typeof m['uuid'] === 'string' && m['uuid'].length > 0 ? m['uuid'] : undefined;
  const withNative = <T extends SdkEnvelope>(env: T): T =>
    nativeId !== undefined ? { ...env, nativeId } : env;
  if (type === 'result') {
    const sessionId = typeof m['session_id'] === 'string' ? m['session_id'] : undefined;
    const result = typeof m['result'] === 'string' ? m['result'] : undefined;
    const structured = m['structured_output'];
    return [
      {
        type: 'result',
        sessionId,
        content: result,
        ...(structured !== undefined ? { structured } : {}),
        raw: msg,
      },
    ];
  }
  if (type === 'rate_limit_event') {
    const info = m['rate_limit_info'];
    if (typeof info === 'object' && info !== null) {
      const i = info as Record<string, unknown>;
      const status = i['status'];
      const rateLimitType = i['rateLimitType'];
      const scope =
        rateLimitType === 'five_hour' ? 'session' : rateLimitType === 'seven_day' ? 'week' : null;
      if (
        scope &&
        (status === 'allowed' || status === 'allowed_warning' || status === 'rejected')
      ) {
        const utilization =
          typeof i['utilization'] === 'number'
            ? Math.min(1, Math.max(0, i['utilization']))
            : undefined;
        const resetsAt = typeof i['resetsAt'] === 'number' ? toEpochMs(i['resetsAt']) : undefined;
        return [
          {
            type: 'system',
            rateLimit: {
              scope,
              window: {
                status,
                ...(utilization !== undefined ? { utilization } : {}),
                ...(resetsAt !== undefined ? { resetsAt } : {}),
              },
            },
            raw: msg,
          },
        ];
      }
    }
    return [{ type: 'system', raw: msg }];
  }
  if (type === 'assistant') {
    const message = m['message'];
    const sessionId = typeof m['session_id'] === 'string' ? m['session_id'] : undefined;
    const content =
      typeof message === 'object' && message !== null
        ? (message as Record<string, unknown>)['content']
        : undefined;
    if (!Array.isArray(content)) {
      return [{ type: 'assistant', content: '', sessionId, raw: msg }];
    }
    const out: SdkEnvelope[] = [];
    const thinking: SdkEnvelope[] = [];
    let text = '';
    const flushText = (): void => {
      if (text.length === 0) return;
      out.push(withNative({ type: 'assistant', content: text, sessionId, raw: msg }));
      text = '';
    };
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as Record<string, unknown>;
      if (b['type'] === 'text' && typeof b['text'] === 'string') {
        text += b['text'];
      } else if (b['type'] === 'thinking' && typeof b['thinking'] === 'string') {
        if (b['thinking'].length > 0) {
          thinking.push(withNative({ type: 'system', thinking: b['thinking'], raw: msg }));
        }
      } else if (b['type'] === 'tool_use') {
        flushText();
        const name = typeof b['name'] === 'string' ? b['name'] : '';
        const callId = typeof b['id'] === 'string' ? b['id'] : '';
        if (name.length === 0 || callId.length === 0) continue;
        toolNames.set(callId, name);
        out.push(
          withNative({ type: 'tool_use', tool: { name, args: b['input'], callId }, raw: msg }),
        );
      }
    }
    flushText();
    // Every prior assistant message shape produced exactly one envelope, even
    // one with `content: ''` — downstream code (and existing tests) rely on
    // that "one message → at least one envelope" guarantee. Only messages
    // with a real tool_use block break that 1:1 mapping on purpose. Thinking
    // rides on envelopes of its own ahead of them, and does not count.
    if (out.length === 0)
      out.push(withNative({ type: 'assistant', content: '', sessionId, raw: msg }));
    return [...thinking, ...out];
  }
  if (type === 'user') {
    // spec/02 § Background task completions. A finished background task is
    // reported on a user message, and is the one thing such a message's own
    // TEXT carries that the chat must show — otherwise the agent visibly
    // reacts to something that was never on screen. Everything else a user
    // message's text carries (the turn's own prompt echo) stays
    // chat-invisible; its `tool_result` blocks (below) are NOT text and get
    // their own `chat.tool_result` envelope so a live tool call's result is
    // visible, matching history.ts's replay reconstruction.
    const summary = taskNotificationSummary(userMessageText(m));
    if (summary !== null) return [{ type: 'system', content: summary, raw: msg }];
    const message = m['message'];
    const content =
      typeof message === 'object' && message !== null
        ? (message as Record<string, unknown>)['content']
        : undefined;
    if (!Array.isArray(content)) return [{ type: 'user', raw: msg }];
    const out: SdkEnvelope[] = [];
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as Record<string, unknown>;
      if (b['type'] !== 'tool_result') continue;
      const callId = typeof b['tool_use_id'] === 'string' ? b['tool_use_id'] : '';
      if (callId.length === 0) continue;
      // The runtime's stand-in for a result it never received: the call may
      // have run. Say so, and log it so the cause can be traced to a restart,
      // stop or reload.
      const replaced = runtimeResult(b['content']);
      const toolName = toolNames.get(callId) ?? 'tool';
      if (replaced?.lost) {
        console.warn(`tool result lost by the agent runtime: ${toolName} (${callId})`);
      }
      out.push(
        withNative({
          type: 'tool_result',
          toolResult: {
            // Named after the matching tool_use seen earlier in this stream
            // (see the `toolNames` doc above). 'tool' is a last-resort,
            // non-empty placeholder for the rare case no matching call is in
            // scope (e.g. this run started mid-turn).
            name: toolName,
            callId,
            result: replaced?.text ?? b['content'],
            ...(b['is_error'] === true || replaced ? { isError: true } : {}),
          },
          raw: msg,
        }),
      );
    }
    if (out.length === 0) return [{ type: 'user', raw: msg }];
    return out;
  }
  // spec/02 § Context compression — the one system message that IS chat-visible.
  if (type === 'system' && m['subtype'] === 'compact_boundary') {
    const compaction = compactionFromSdkMetadata(m['compact_metadata']);
    return [{ type: 'system', content: compactionSummaryLine(compaction), compaction, raw: msg }];
  }
  // spec/02 § Provider-level context — Claude Code's OWN `type: "attachment"`
  // stream entries (environment, model identity, token counts, ...). Same
  // translation `history.ts`'s replay path uses, so a live turn and a replayed
  // one describe the identical shape.
  if (type === 'attachment') {
    const item = translateAttachment(m);
    if (item === null) return [{ type: 'system', raw: msg }];
    return [{ type: 'provider_context', providerContext: item, raw: msg }];
  }
  return [{ type: 'system', raw: msg }];
}
