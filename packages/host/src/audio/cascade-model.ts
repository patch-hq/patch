// The text model of a Local voice agent call (cascade.ts): one streaming chat
// request per model round, with tool calling, over the OpenAI chat completions
// protocol, which OpenAI and Gemini (its OpenAI-compatible endpoint) both speak.
//
// NO FALLBACK: a refusal is thrown in the provider's own words, an out-of-credits
// one as the shared provider-limit error (providerLimits.ts), and a stream that
// ends with neither words nor a tool call is a failure, never an empty reply.

import type { LocalModelProvider } from '@patch/wire/audio';
import { readKey, type KeySource } from './keySource.js';
import { throwIfProviderLimit } from './providerLimits.js';
import type { EngineTokens } from './voiceCost.js';
import type { DeclaredTool } from './voiceAgentCall.js';

export class CascadeModelError extends Error {
  override readonly name = 'CascadeModelError';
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

const ENDPOINTS: Record<LocalModelProvider, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
};

/**
 * Extra request fields a model needs to answer a spoken turn quickly: the
 * reasoning models think for seconds unless told not to.
 */
const FAST_FIELDS: Record<string, Record<string, unknown>> = {
  'gpt-5.4-nano': { reasoning_effort: 'none' },
  'gpt-5.4-mini': { reasoning_effort: 'none' },
  'gemini-3.5-flash-lite': { reasoning_effort: 'none' },
};

export interface OpenAiChatModelOptions {
  provider: LocalModelProvider;
  model: string;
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

async function refusal(provider: LocalModelProvider, res: Response): Promise<never> {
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
  );
}

/** The streaming chat model of one provider. */
export function openAiChatModel(opts: OpenAiChatModelOptions): CascadeModel {
  const doFetch = opts.fetchImpl ?? fetch;
  const url = opts.url ?? ENDPOINTS[opts.provider];
  return {
    async *stream(req) {
      const key = readKey(opts.apiKey);
      if (key === undefined) {
        throw new CascadeModelError(`no ${opts.provider} key on this host`);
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
          ...(FAST_FIELDS[opts.model] ?? {}),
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
