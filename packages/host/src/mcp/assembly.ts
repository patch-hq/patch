import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toolResult, type ToolCtx } from './ctx.js';
import { registerCrossChat } from './crossChat.js';
import { registerDocs } from './docs.js';
import { registerSpawn } from './spawn.js';
import { registerTimers } from './timers.js';
import { registerScreens } from './screens.js';
import { registerWatches } from './watches.js';
import { registerGoals } from './goals.js';
import { registerBackground } from './background.js';
import { registerBrowser } from './browser.js';
import { registerChatReads } from './chatReads.js';
import { registerReach } from './reach.js';
import { registerArtifacts } from './artifacts.js';
import { registerPads } from './pads.js';
import { registerVoice } from './voice.js';
import { wrapRegisterTool } from './register.js';
import { routeRequest, withRetry } from './transport.js';

export interface PatchToolsServerOptions {
  /** UDS path for host control HTTP. */
  hostSocketPath: string;
  /** chatId baked into env (PATCH_CHAT_ID). */
  chatId: string;
  /**
   * The host's current local key (PATCH_DAEMON_LOCAL_KEY), presented as a
   * Bearer on every socket call (spec/02 § MCP server). The host minted it
   * and put it in this child's environment. The host rotates the key on every
   * start, but this child outlives a host restart, so a string is only the
   * value at launch: pass a function to read the current key on each call.
   */
  localKey: string | (() => string);
  /**
   * Which branch this turn is running on (spec/04 § Branching — PATCH_BRANCH_ID).
   * Absent for a turn on the chat's active branch (every turn before parallel
   * branches existed) — `patch_send_back` has nothing to send FROM in that
   * case and refuses saying so.
   */
  branchId?: string;
  /**
   * The user's edits of tool descriptions, by tool name (spec/06 § Tool
   * prompts). A tool named here is registered with this text instead of the
   * one written beside it.
   */
  toolPromptOverrides?: Record<string, string>;
  /**
   * A browser tab is already open on this host as the server starts. The gated
   * browser tools are switched on by `patch_browser_open` for the life of this
   * process, so a process started after that call (a restarted session) would
   * otherwise lose them while the tab it opened is still there.
   */
  browserTabsOpen?: boolean;
  /**
   * Tools not offered to this chat (`--omit-tools=a,b` on the command line):
   * Patch's versions of tools the provider keeps natively.
   */
  omitTools?: readonly string[];
}

/** Each Patch tool's built-in description, by tool name — what an edit replaces. */
export function patchToolDescriptions(): Record<string, string> {
  const server = buildPatchToolsServer({
    hostSocketPath: '/dev/null',
    chatId: 'defaults',
    localKey: 'defaults',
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
        'To show a design or UI for the user to react to, use a Pad (patch_pad_create) instead of describing it.',
    },
  );
  const enableBrowserTools = wrapRegisterTool(server, opts);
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
  };
  // The order is the order of `tools/list`.
  for (const register of [
    registerCrossChat,
    registerDocs,
    registerSpawn,
    registerTimers,
    registerScreens,
    registerWatches,
    registerGoals,
    registerBackground,
    registerBrowser,
    registerChatReads,
    registerReach,
    registerArtifacts,
    registerPads,
    registerVoice,
  ]) {
    register(ctx);
  }
  if (opts.browserTabsOpen) enableBrowserTools();
  return server;
}
