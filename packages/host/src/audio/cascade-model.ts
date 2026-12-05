// The text model of a Local voice agent call (cascade.ts): one streaming chat
// request per model round, with tool calling. OpenAI, Gemini and Groq speak the
// OpenAI chat completions protocol (Gemini and Groq on their compatible
// endpoints); Anthropic's own Messages protocol is spoken natively. Each call
// uses the account's key for the model's provider.
//
// NO FALLBACK: a refusal is thrown in the provider's own words, an out-of-credits
// one as the shared provider-limit error (providerLimits.ts), and a stream that
// ends with neither words nor a tool call is a failure, never an empty reply.

import type { KeyedLocalProvider, LocalModel } from '@patch/wire/audio';
import { anthropicKeyHeaders, providerKeyInfo } from '@patch/wire';
import { readKey, type KeySource } from './keySource.js';
import { throwIfProviderLimit } from './providerLimits.js';
import type { EngineTokens } from './voiceCost.js';
import type { DeclaredTool } from './voiceAgentCall.js';

export class CascadeModelError extends Error {
  override readonly name = 'CascadeModelError';
  /** The provider's HTTP status and own words, when it refused the request. */
  readonly refusal: { status: number; said: string } | undefined;
  constructor(
    message: string,
    opts: ErrorOptions & { refusal?: { status: number; said: string } } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.refusal = opts.refusal;
  }
}

/** One message of the conversation the text model is given. */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: {
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ModelToolCall {
  id: string;
  name: string;
  /** The arguments as the model wrote them: a JSON object, or text that is not one. */
  args: string;
}

/** What one round of the model produces, in order. */
export type ModelEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_calls'; calls: ModelToolCall[] }
  | { type: 'usage'; tokens: EngineTokens };

export interface ModelRequest {
  messages: ChatMessage[];
  tools: DeclaredTool[];
  signal: AbortSignal;
}

/** The text model a call speaks through. */
export interface CascadeModel {
  stream(req: ModelRequest): AsyncIterable<ModelEvent>;
}

const ENDPOINTS: Record<Exclude<KeyedLocalProvider, 'anthropic'>, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
};
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

export interface OpenAiChatModelOptions {
  provider: Exclude<KeyedLocalProvider, 'anthropic'>;
  model: string;
  /** The effort that keeps a spoken turn quick (`LOCAL_MODELS`), for a model that reasons. */
  reasoningEffort?: LocalModel['reasoningEffort'] | undefined;
  apiKey: KeySource;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  url?: string;
}

interface ChatChunk {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  } | null;
}

async function refusal(provider: KeyedLocalProvider, res: Response): Promise<never> {
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 300);
  let errorCode: string | undefined;
  try {
    const parsed = JSON.parse(body) as unknown;
    const j = (Array.isArray(parsed) ? parsed[0] : parsed) as {
      error?: { message?: string; code?: string | number; type?: string; status?: string };
    };
    if (j.error?.message) detail = j.error.message;
    errorCode = String(j.error?.code ?? j.error?.status ?? j.error?.type ?? '');
  } catch {
    // Not JSON: the raw text above stands.
  }
  throwIfProviderLimit(provider, {
    status: res.status,
    ...(errorCode !== undefined ? { errorCode } : {}),
    text: detail,
  });
  throw new CascadeModelError(
    `${provider} chat failed: HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
    { refusal: { status: res.status, said: detail } },
  );
}

/** The refusal for a model whose provider the account holds no key for. */
function missingKey(provider: KeyedLocalProvider): string {
  return `The account has no ${providerKeyInfo(provider).label} key. Add it in Settings → Connected services.`;
}

/** The streaming chat model of an OpenAI-protocol provider. */
export function openAiChatModel(opts: OpenAiChatModelOptions): CascadeModel {
  const doFetch = opts.fetchImpl ?? fetch;
  const url = opts.url ?? ENDPOINTS[opts.provider];
  return {
    async *stream(req) {
      const key = readKey(opts.apiKey);
      if (key === undefined) {
        throw new CascadeModelError(missingKey(opts.provider));
      }
      const res = await doFetch(url, {
        method: 'POST',
        signal: req.signal,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: opts.model,
          messages: req.messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(req.tools.length > 0
            ? {
                tools: req.tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
              }
            : {}),
          ...(opts.reasoningEffort !== undefined ? { reasoning_effort: opts.reasoningEffort } : {}),
        }),
      });
      if (!res.ok) await refusal(opts.provider, res);
      if (!res.body) throw new CascadeModelError(`${opts.provider} chat returned no body`);
      const calls = new Map<number, ModelToolCall>();
      let sawOutput = false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '' || data === '[DONE]') continue;
            const chunk = JSON.parse(data) as ChatChunk;
            const delta = chunk.choices?.[0]?.delta;
            if (delta?.content) {
              sawOutput = true;
              yield { type: 'text', delta: delta.content };
            }
            for (const tc of delta?.tool_calls ?? []) {
              sawOutput = true;
              const cur = calls.get(tc.index) ?? { id: '', name: '', args: '' };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.args += tc.function.arguments;
              calls.set(tc.index, cur);
            }
            if (chunk.usage) {
              const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
              yield {
                type: 'usage',
                tokens: {
                  textIn: Math.max(0, (chunk.usage.prompt_tokens ?? 0) - cached),
                  audioIn: 0,
                  imageIn: 0,
                  cachedIn: cached,
                  textOut: chunk.usage.completion_tokens ?? 0,
                  audioOut: 0,
                },
              };
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      if (calls.size > 0) {
        yield {
          type: 'tool_calls',
          calls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c),
        };
      } else if (!sawOutput) {
        throw new CascadeModelError(`${opts.provider} ${opts.model} answered with nothing`);
      }
    },
  };
}

export interface AnthropicChatModelOptions {
  model: string;
  /** Claude 5.5 thinks by default; `low` effort keeps a spoken turn quick (`LOCAL_MODELS`). */
  reasoningEffort?: LocalModel['reasoningEffort'] | undefined;
  apiKey: KeySource;
  /** The workspace an organisation-level key works in (`anthropic-workspace-id`). */
  workspaceId?: KeySource;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  url?: string;
}

/** Reply-length cap: a spoken turn is a few sentences, and the API requires one. */
const ANTHROPIC_MAX_TOKENS = 1024;

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string };
interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicBlock[];
}

/**
 * The conversation in Anthropic's shape: the system text on its own, tool calls
 * as `tool_use` blocks and their results as `tool_result` blocks of the next user
 * turn, and consecutive same-role messages merged (the API requires alternation).
 */
export function toAnthropicMessages(messages: ChatMessage[]): {
  system: string;
  messages: AnthropicMessage[];
} {
  const system: string[] = [];
  const out: AnthropicMessage[] = [];
  const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[]): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last?.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') system.push(m.content);
    else if (m.role === 'user') push('user', [{ type: 'text', text: m.content }]);
    else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }]);
    } else if (m.role === 'assistant') {
      const blocks: AnthropicBlock[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.tool_calls ?? []) {
        let input: unknown;
        try {
          input = JSON.parse(c.function.arguments || '{}');
        } catch {
          input = {};
        }
        blocks.push({ type: 'tool_use', id: c.id, name: c.function.name, input });
      }
      push('assistant', blocks);
    }
  }
  return { system: system.join('\n\n'), messages: out };
}

interface AnthropicEvent {
  type: string;
  index?: number;
  message?: { usage?: AnthropicUsage };
  usage?: AnthropicUsage;
  content_block?: { type: string; id?: string; name?: string };
  delta?: { type: string; text?: string; partial_json?: string };
  error?: { type?: string; message?: string };
}
interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** The streaming chat model of Anthropic's Messages API. */
export function anthropicChatModel(opts: AnthropicChatModelOptions): CascadeModel {
  const doFetch = opts.fetchImpl ?? fetch;
  const url = opts.url ?? ANTHROPIC_URL;
  return {
    async *stream(req) {
      const key = readKey(opts.apiKey);
      if (key === undefined) throw new CascadeModelError(missingKey('anthropic'));
      const { system, messages } = toAnthropicMessages(req.messages);
      const res = await doFetch(url, {
        method: 'POST',
        signal: req.signal,
        headers: {
          ...anthropicKeyHeaders(key, readKey(opts.workspaceId)),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: opts.model,
          max_tokens: ANTHROPIC_MAX_TOKENS,
          stream: true,
          ...(opts.reasoningEffort === 'low' ? { output_config: { effort: 'low' } } : {}),
          // The system prompt and tools are the same every round of a call: cached.
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          messages,
          ...(req.tools.length > 0
            ? {
                tools: req.tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  input_schema: t.parameters,
                })),
              }
            : {}),
        }),
      });
      if (!res.ok) await refusal('anthropic', res);
      if (!res.body) throw new CascadeModelError('anthropic chat returned no body');
      const calls = new Map<number, ModelToolCall>();
      let sawOutput = false;
      let usage: AnthropicUsage = {};
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '') continue;
            const ev = JSON.parse(data) as AnthropicEvent;
            if (ev.type === 'error') {
              throw new CascadeModelError(
                `anthropic chat failed: ${ev.error?.message ?? ev.error?.type ?? 'unknown error'}`,
              );
            }
            if (ev.type === 'message_start') usage = { ...usage, ...ev.message?.usage };
            if (ev.type === 'message_delta') usage = { ...usage, ...ev.usage };
            if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
              sawOutput = true;
              calls.set(ev.index ?? calls.size, {
                id: ev.content_block.id ?? '',
                name: ev.content_block.name ?? '',
                args: '',
              });
            }
            if (ev.type === 'content_block_delta') {
              if (ev.delta?.type === 'text_delta' && ev.delta.text) {
                sawOutput = true;
                yield { type: 'text', delta: ev.delta.text };
              }
              if (ev.delta?.type === 'input_json_delta') {
                const cur = calls.get(ev.index ?? -1);
                if (cur) cur.args += ev.delta.partial_json ?? '';
              }
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      const cached = usage.cache_read_input_tokens ?? 0;
      yield {
        type: 'usage',
        tokens: {
          // Cache writes are billed above the input rate; counted as input here.
          textIn: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
          audioIn: 0,
          imageIn: 0,
          cachedIn: cached,
          textOut: usage.output_tokens ?? 0,
          audioOut: 0,
        },
      };
      if (calls.size > 0) {
        yield {
          type: 'tool_calls',
          calls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c),
        };
      } else if (!sawOutput) {
        throw new CascadeModelError(`anthropic ${opts.model} answered with nothing`);
      }
    },
  };
}

/** The text model for a Local voice agent's choice: the provider's own protocol, the account's key. */
export function chatModel(opts: {
  provider: KeyedLocalProvider;
  model: string;
  reasoningEffort?: LocalModel['reasoningEffort'] | undefined;
  apiKey: KeySource;
  /** Anthropic only: see `AnthropicChatModelOptions.workspaceId`. */
  workspaceId?: KeySource;
  fetchImpl?: typeof fetch;
}): CascadeModel {
  const { provider, workspaceId, ...rest } = opts;
  return provider === 'anthropic'
    ? anthropicChatModel({ ...rest, ...(workspaceId !== undefined ? { workspaceId } : {}) })
    : openAiChatModel({ provider, ...rest });
}
