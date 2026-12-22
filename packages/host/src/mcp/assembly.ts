import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toolResult, type ToolCtx } from './ctx.js';
import { registerCrossChat } from './crossChat.js';
import { registerDocs } from './docs.js';
import { registerSpawn } from './spawn.js';
import { registerTimers } from './timers.js';
import { registerScreens } from './screens.js';
import { registerWatches } from './watches.js';
import { registerWebhooks } from './webhooks.js';
import { registerGoals } from './goals.js';
import { registerJudge } from './judge.js';
import { registerBackground } from './background.js';
import { registerBrowser } from './browser.js';
import { registerScreen } from './screen.js';
import { registerChatReads } from './chatReads.js';
import { registerReach } from './reach.js';
import { registerDecisions } from './decisions.js';
import { registerArtifacts } from './artifacts.js';
import { registerPads } from './pads.js';
import { registerViews } from './views.js';
import { registerExperimental } from './experimental.js';
import { registerManager } from './manager.js';
import { registerVoice } from './voice.js';
import { wrapRegisterTool } from './register.js';
import { routeRequest, withRetry } from './transport.js';

export interface PatchToolsServerOptions {
  /** UDS path for host control HTTP. */
  hostSocketPath: string;
  /** chatId baked into env (PATCH_CHAT_ID). */
  chatId: string;
  /**
   * The host's local key, presented as a Bearer on every socket call. The host
   * rotates it on every start but this child outlives a host restart, so a
   * string is only the value at launch: pass a function to read the current key
   * on each call.
   */
  localKey: string | (() => string);
  /** The side branch this turn runs on (PATCH_BRANCH_ID); absent on the chat's active branch. */
  branchId?: string;
  /**
   * The user's edits of tool prompts, by catalogue id: `tool.<name>` for a description,
   * `tool.<name>.<path>` for a parameter's, `tools.server-instructions` for the server's own text.
   */
  toolPromptOverrides?: Record<string, string>;
  /**
   * A browser tab is already open on this computer as the server starts. The gated
   * browser tools are switched on by `patch_browser_open` for the life of this
   * process, so a restarted session would otherwise lose them while its tab is
   * still there.
   */
  browserTabsOpen?: boolean;
  /** Tools not offered to this chat (`--omit-tools=a,b`): Patch's versions of tools the provider keeps natively. */
  omitTools?: readonly string[];
  /**
   * `judge`: only a goal's judge tools, for a judge chat. `catalogue`: every tool including the
   * judge's, for the list of tool prompts. Absent: every tool a chat has.
   */
  toolset?: 'judge' | 'catalogue';
}

/** Each Patch tool's built-in description, by tool name — what an edit replaces. */
export function patchToolDescriptions(): Record<string, string> {
  const server = buildPatchToolsServer({
    hostSocketPath: '/dev/null',
    chatId: 'defaults',
    localKey: 'defaults',
    toolset: 'catalogue',
  });
  const registered = (
    server as unknown as { _registeredTools: Record<string, { description?: string }> }
  )._registeredTools;
  return Object.fromEntries(
    Object.entries(registered).map(([name, t]) => [name, t.description ?? '']),
  );
}

/**
 * Build the MCP server with the full patch tool catalogue. Caller wires it
 * to a transport (stdio in production, in-memory pair in tests).
 */
export function buildPatchToolsServer(opts: PatchToolsServerOptions): McpServer {
  const server = new McpServer(
    { name: 'patch-tools', version: '0.1.0' },
    {
      capabilities: { tools: {} },
      instructions:
        opts.toolPromptOverrides?.['tools.server-instructions'] ??
        'To show a design or UI for the user to react to, use a Pad (patch_pad_create) instead of describing it.',
    },
  );
  const enableToolset = wrapRegisterTool(server, opts);
  const enableBrowserTools = (): void => enableToolset('browser');
  const call: ToolCtx['call'] = (entry, input) => {
    const localKey = typeof opts.localKey === 'function' ? opts.localKey() : opts.localKey;
    return withRetry(() => routeRequest(opts.hostSocketPath, localKey, entry, input));
  };
  const ctx: ToolCtx = {
    server,
    caller: { chatId: opts.chatId, branchId: opts.branchId },
    call,
    run: async (entry, input) => toolResult(await call(entry, input)),
    enableBrowserTools,
    enableScreenTools: () => enableToolset('screen'),
  };
  // The order is the order of `tools/list`.
  const ordinary = [
    registerCrossChat,
    registerDocs,
    registerSpawn,
    registerTimers,
    registerScreens,
    registerWatches,
    registerWebhooks,
    registerGoals,
    registerBackground,
    registerBrowser,
    registerScreen,
    registerChatReads,
    registerReach,
    registerDecisions,
    registerArtifacts,
    registerPads,
    registerViews,
    registerExperimental,
    registerManager,
    registerVoice,
  ];
  const registers =
    opts.toolset === 'judge'
      ? [registerJudge]
      : opts.toolset === 'catalogue'
        ? [...ordinary, registerJudge]
        : ordinary;
  for (const register of registers) register(ctx);
  if (opts.browserTabsOpen) enableBrowserTools();
  return server;
}
