// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { loadSdk, SdkRunOptions, VoiceTurnEvent, VoiceTurnOptions } from '../../sdkBackend.js';
import { buildSdkEnv, sdkFlagSettings } from './env.js';

import { createLimitEventMemory } from './limits.js';

import {
  claudeEnsure,
  claudeInstallGate,
  forgetClaudeExecutable,
  hostOpts,
  SHARED_OPTS,
} from './options.js';

/** The server name the voice's tools are offered under; Claude Code prefixes tool names with `mcp__<server>__`. */
const VOICE_TOOLS_SERVER = 'voice';

const VOICE_TOOL_PREFIX = `mcp__${VOICE_TOOLS_SERVER}__`;

/**
 * One round of a Local voice call's text model, run through Claude Code on a
 * Claude account (spec/07 § The voice agent). Bare: no Claude Code tools,
 * settings, skills, memory or session file; the voice's own tools are offered
 * through an in-process tool server with their JSON schemas as given. The round
 * ends when the model's message does: a tool call is handed back for the voice's
 * toolbox to run (never run here), so the query is stopped there, and the next
 * round is a new query with the results in its prompt.
 */
export async function* realVoiceTurn(opts: VoiceTurnOptions): AsyncGenerator<VoiceTurnEvent> {
  if (claudeInstallGate) {
    await claudeInstallGate;
    forgetClaudeExecutable();
  }
  if (claudeEnsure) {
    const problem = await claudeEnsure();
    if (problem !== undefined) throw new Error(problem);
  }
  const { query } = await loadSdk();
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } =
    await import('@modelcontextprotocol/sdk/types.js');
  const runOpts: SdkRunOptions = {
    prompt: opts.parts.join('\n'),
    inferenceProfile: 'classifier',
    cwd: opts.cwd,
    abortController: opts.abortController,
    oauthAccessToken: opts.oauthAccessToken,
    bedrock: opts.bedrock,
    model: opts.model,
  };
  const { env } = buildSdkEnv(runOpts);
  const settings = sdkFlagSettings(runOpts);
  // The voice's tools, as the model should see them. Never called: the round stops at the call.
  const tools = new McpServer({ name: VOICE_TOOLS_SERVER, version: '1.0.0' });
  tools.server.registerCapabilities({ tools: {} });
  tools.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: opts.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: { type: 'object' as const, ...t.parameters },
    })),
  }));
  tools.server.setRequestHandler(CallToolRequestSchema, () => ({
    content: [{ type: 'text' as const, text: '' }],
  }));
  const stop = new AbortController();
  const onAbort = (): void => stop.abort();
  if (opts.abortController.signal.aborted) stop.abort();
  else opts.abortController.signal.addEventListener('abort', onAbort, { once: true });
  const message: SDKUserMessage = {
    type: 'user',
    message: {
      role: 'user',
      content: opts.parts.map((text) => ({ type: 'text' as const, text })),
    },
    parent_tool_use_id: null,
  };
  const q = query({
    prompt: (async function* () {
      yield message;
    })(),
    options: {
      cwd: opts.cwd,
      abortController: stop,
      model: opts.model,
      effort: opts.effort,
      permissionMode: 'bypassPermissions',
      ...SHARED_OPTS,
      ...hostOpts(runOpts),
      env,
      settings,
      tools: [],
      allowedTools: [`${VOICE_TOOL_PREFIX}*`],
      skills: [],
      settingSources: [],
      systemPrompt: opts.systemPrompt,
      thinking: { type: 'disabled' },
      maxTurns: 1,
      persistSession: false,
      mcpServers: {
        [VOICE_TOOLS_SERVER]: { type: 'sdk', name: VOICE_TOOLS_SERVER, instance: tools },
      },
    },
  });
  const limitEvents = createLimitEventMemory();
  const calls: { id: string; name: string; args: string }[] = [];
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let ended = false;
  let sawOutput = false;
  try {
    for await (const msg of q) {
      limitEvents.note(msg);
      limitEvents.assertNotAnError(msg);
      const m = msg as {
        type?: string;
        event?: {
          type?: string;
          message?: { usage?: Record<string, number> };
          usage?: Record<string, number>;
          delta?: { type?: string; text?: string };
        };
        message?: { content?: { type?: string; id?: string; name?: string; input?: unknown }[] };
      };
      if (m.type === 'stream_event' && m.event) {
        const ev = m.event;
        if (ev.type === 'message_start') {
          const u = ev.message?.usage ?? {};
          usage.input += u['input_tokens'] ?? 0;
          usage.cacheRead += u['cache_read_input_tokens'] ?? 0;
          usage.cacheWrite += u['cache_creation_input_tokens'] ?? 0;
          usage.output += u['output_tokens'] ?? 0;
        } else if (ev.type === 'message_delta') {
          // `output_tokens` here is the message's total, and message_start's was a placeholder.
          usage.output = ev.usage?.['output_tokens'] ?? usage.output;
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          if (ev.delta.text) {
            sawOutput = true;
            yield { type: 'text', delta: ev.delta.text };
          }
        } else if (ev.type === 'message_stop') {
          ended = true;
          break;
        }
      } else if (m.type === 'assistant') {
        for (const b of m.message?.content ?? []) {
          if (b.type === 'tool_use' && b.name?.startsWith(VOICE_TOOL_PREFIX)) {
            sawOutput = true;
            calls.push({
              id: b.id ?? '',
              name: b.name.slice(VOICE_TOOL_PREFIX.length),
              args: JSON.stringify(b.input ?? {}),
            });
          }
        }
      }
    }
  } finally {
    opts.abortController.signal.removeEventListener('abort', onAbort);
    // The round is over: stop the process, which would otherwise carry on into its own next step.
    stop.abort();
  }
  if (!ended && !sawOutput) {
    throw new Error(`Claude ${opts.model} answered with nothing`);
  }
  yield { type: 'usage', tokens: usage };
  if (calls.length > 0) yield { type: 'tool_calls', calls };
}
