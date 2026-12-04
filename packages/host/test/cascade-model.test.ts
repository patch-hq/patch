// The Local voice agent's text model: Anthropic's Messages protocol and the
// OpenAI-protocol providers, each called with the account's key.

import { describe, expect, it } from 'vitest';
import {
  CascadeModelError,
  anthropicChatModel,
  chatModel,
  toAnthropicMessages,
  type ChatMessage,
  type ModelEvent,
} from '../src/audio/cascade-model.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';

const sse = (events: unknown[]): Response =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const e of stream) out.push(e);
  return out;
}

const req = (tools: { name: string }[] = []) => ({
  messages: [{ role: 'user', content: 'hi' }] as ChatMessage[],
  tools: tools.map((t) => ({ name: t.name, description: 'd', parameters: { type: 'object' } })),
  signal: new AbortController().signal,
});

describe('toAnthropicMessages', () => {
  it('moves the system text out, turns tool calls and results into blocks, and alternates roles', () => {
    const { system, messages } = toAnthropicMessages([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'what is on' },
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [
          {
            id: 't1',
            type: 'function',
            function: { name: 'agenda', arguments: '{"day":"today"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 't1', content: 'nothing' },
      { role: 'user', content: 'and tomorrow' },
    ]);
    expect(system).toBe('Be brief.');
    expect(messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'what is on' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 't1', name: 'agenda', input: { day: 'today' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'nothing' },
          { type: 'text', text: 'and tomorrow' },
        ],
      },
    ]);
  });
});

describe('anthropicChatModel', () => {
  const model = (fetchImpl: typeof fetch, apiKey: string | undefined = 'sk-ant-test') =>
    anthropicChatModel({ model: 'claude-haiku-5-5', apiKey, fetchImpl, reasoningEffort: 'low' });

  it('streams text, then usage', async () => {
    const events = await collect(
      model((async () =>
        sse([
          {
            type: 'message_start',
            message: { usage: { input_tokens: 50, cache_read_input_tokens: 10 } },
          },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
          { type: 'message_delta', usage: { output_tokens: 3 } },
        ])) as unknown as typeof fetch).stream(req()),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'Hello' },
      {
        type: 'usage',
        tokens: { textIn: 50, audioIn: 0, imageIn: 0, cachedIn: 10, textOut: 3, audioOut: 0 },
      },
    ]);
  });

  it('assembles a tool call from its streamed json', async () => {
    const events = await collect(
      model((async () =>
        sse([
          {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'tu1', name: 'agenda' },
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '{"day":' },
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '"today"}' },
          },
        ])) as unknown as typeof fetch).stream(req([{ name: 'agenda' }])),
    );
    expect(events.at(-1)).toEqual({
      type: 'tool_calls',
      calls: [{ id: 'tu1', name: 'agenda', args: '{"day":"today"}' }],
    });
  });

  it('sends the account key and the tools in Anthropic’s shape', async () => {
    let sent: { headers: Record<string, string>; body: Record<string, unknown> } | undefined;
    await collect(
      model((async (_url: string, init: RequestInit) => {
        sent = {
          headers: init.headers as Record<string, string>,
          body: JSON.parse(init.body as string),
        };
        return sse([
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } },
        ]);
      }) as unknown as typeof fetch).stream(req([{ name: 'agenda' }])),
    );
    expect(sent!.headers['x-api-key']).toBe('sk-ant-test');
    expect(sent!.headers['anthropic-workspace-id']).toBeUndefined();
    // Claude 5.5 thinks by default; a spoken turn asks for the quickest effort.
    expect(sent!.body['output_config']).toEqual({ effort: 'low' });
    expect(sent!.body['tools']).toEqual([
      { name: 'agenda', description: 'd', input_schema: { type: 'object' } },
    ]);
  });

  it('names the workspace of an organisation-level key, read when the request goes out', async () => {
    let headers: Record<string, string> = {};
    let workspace = 'wrkspc_old';
    const m = anthropicChatModel({
      model: 'claude-haiku-5-5',
      apiKey: 'sk-ant-test',
      workspaceId: () => workspace,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        headers = init.headers as Record<string, string>;
        return sse([
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } },
        ]);
      }) as unknown as typeof fetch,
    });
    workspace = 'wrkspc_new';
    await collect(m.stream(req([])));
    expect(headers['anthropic-workspace-id']).toBe('wrkspc_new');
  });

  it('sends no effort for a model that takes none', async () => {
    let body: Record<string, unknown> | undefined;
    await collect(
      anthropicChatModel({
        model: 'claude-x',
        apiKey: 'sk-ant-test',
        fetchImpl: (async (_url: string, init: RequestInit) => {
          body = JSON.parse(init.body as string);
          return sse([
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } },
          ]);
        }) as unknown as typeof fetch,
      }).stream(req()),
    );
    expect(body).not.toHaveProperty('output_config');
  });

  it('with no key, says the account has none and where to add it', async () => {
    await expect(
      collect(model((async () => sse([])) as unknown as typeof fetch, '').stream(req())),
    ).rejects.toThrow('The account has no Anthropic key. Add it in Settings → Connected services.');
  });

  it('an out-of-credits refusal is the shared limit error', async () => {
    await expect(
      collect(
        model((async () =>
          Response.json(
            { error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } },
            { status: 400 },
          )) as unknown as typeof fetch).stream(req()),
      ),
    ).rejects.toBeInstanceOf(ProviderLimitError);
  });

  it('a stream with no words and no tool call is a failure, never an empty reply', async () => {
    await expect(
      collect(
        model((async () => sse([{ type: 'message_stop' }])) as unknown as typeof fetch).stream(
          req(),
        ),
      ),
    ).rejects.toBeInstanceOf(CascadeModelError);
  });
});

describe('chatModel', () => {
  it('speaks Anthropic’s protocol for Anthropic and the OpenAI protocol for the rest, each at its own endpoint', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return sse([{ choices: [{ delta: { content: 'x' } }] }, { type: 'message_stop' }]);
    }) as unknown as typeof fetch;
    for (const provider of ['openai', 'gemini', 'groq', 'anthropic'] as const) {
      await collect(
        chatModel({ provider, model: 'm', apiKey: 'k-0000000000000000', fetchImpl }).stream(req()),
      ).catch(() => undefined);
    }
    expect(urls).toEqual([
      'https://api.openai.com/v1/chat/completions',
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      'https://api.groq.com/openai/v1/chat/completions',
      'https://api.anthropic.com/v1/messages',
    ]);
  });
});
