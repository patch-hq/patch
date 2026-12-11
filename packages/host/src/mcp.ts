// patch-tools-server — stdio MCP server launched by every SDK query.
//
// Per spec/02-host.md "MCP server" + spec/06 ## Cross-chat tools: the SDK
// passes inline mcpServers configuration that boots this script. The MCP
// child reads PATCH_CHAT_ID + PATCH_DAEMON_SOCKET from env and tags every
// tool call with chatId. Side effects round-trip back to the host over
// the UDS internal endpoints (no auth — same host, same user, mode-0600
// socket, per spec/02 "No auth").
//
// The tools are thin wrappers over the host's
// `/internal/*` endpoints. The heavy lifting lives host-side.

import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { PhoneCommand } from '@patch/wire';
import { strictArgsSchema } from './toolArgs.js';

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

interface UdsRequestOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** Bearer presented on the socket. */
  localKey?: string;
}

const CHAT_ID_PARAM = "The target chat's id (from patch_list_chats).";
/** The image plus the viewport it was taken in, so coordinates stay unambiguous. */
function screenshotResult(res: { data: string; mimeType: string; width: number; height: number }) {
  return {
    content: [
      { type: 'image' as const, data: res.data, mimeType: res.mimeType },
      { type: 'text' as const, text: `viewport ${res.width}x${res.height}` },
    ],
  };
}

/** Drops `undefined` so an optional tool argument is absent from the request, not null. */
function definedOnly(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** The one browser tool that is always listed; calling it enables the others. */
const BROWSER_ENTRY_TOOL = 'patch_browser_open';
const TAB_ID_PARAM = 'The tabId returned by patch_browser_open (or listed by patch_browser_tabs).';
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

/** The tool names after `--omit-tools=` in the server's arguments; none when absent. */
export function parseOmitToolsArg(argv: readonly string[]): string[] {
  const arg = argv.find((a) => a.startsWith('--omit-tools='));
  return (arg?.slice('--omit-tools='.length) ?? '').split(',').filter((n) => n.length > 0);
}

/** The host's answer to `GET /internal/tool-prompts`: tool name → description; anything else is a bug to surface. */
export function parseToolPromptOverrides(parsed: unknown): Record<string, string> {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('patch-tools-server: the host sent tool prompts that are not an object');
  }
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== 'string') {
      throw new Error(`patch-tools-server: the host's tool prompt for ${k} is not a string`);
    }
  }
  return parsed as Record<string, string>;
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
  const callerChatId = opts.chatId;
  const callerBranchId = opts.branchId;

  // The browser toolset is ~25 tools most sessions never touch, so only
  // `patch_browser_open` is listed up front. Calling it switches the rest on
  // (the server tells the client the tool list changed); until then they do
  // not exist for the session.
  const gatedBrowserTools: Array<{ enable: () => void }> = [];
  const registerTool = server.registerTool.bind(server) as typeof server.registerTool;
  server.registerTool = ((name: string, ...rest: unknown[]) => {
    const override = opts.toolPromptOverrides?.[name];
    if (override !== undefined) {
      const config = rest[0] as Record<string, unknown>;
      rest[0] = { ...config, description: override };
    }
    // Every tool's arguments are strict, whichever tool this is (src/toolArgs.ts).
    const config = rest[0] as { inputSchema?: unknown };
    const shape = config.inputSchema;
    if (shape !== undefined && shape !== null && !(shape instanceof z.ZodType)) {
      rest[0] = { ...config, inputSchema: strictArgsSchema(name, shape as z.ZodRawShape) };
    }
    const tool = (
      registerTool as (n: string, ...r: unknown[]) => { enable: () => void; disable: () => void }
    )(name, ...rest);
    if (opts.omitTools?.includes(name)) {
      (tool as unknown as { remove: () => void }).remove();
      return tool;
    }
    if (name.startsWith('patch_browser_') && name !== BROWSER_ENTRY_TOOL) {
      tool.disable();
      gatedBrowserTools.push(tool);
    }
    return tool;
  }) as typeof server.registerTool;
  let browserEnabled = false;
  const enableBrowserTools = (): void => {
    if (browserEnabled) return;
    browserEnabled = true;
    for (const t of gatedBrowserTools) t.enable();
  };
  // Registered below; switched on once they exist.
  const enableIfTabsOpen = (): void => {
    if (opts.browserTabsOpen) enableBrowserTools();
  };

  function uds<T>(req: UdsRequestOptions): Promise<T> {
    const localKey = typeof opts.localKey === 'function' ? opts.localKey() : opts.localKey;
    return withRetry(() => udsRequest<T>(opts.hostSocketPath, { ...req, localKey }));
  }

  function toolResult(payload: unknown): { content: { type: 'text'; text: string }[] } {
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  }

  // ---- patch_peek ---------------------------------------------------------
  server.registerTool(
    'patch_peek',
    {
      description:
        "Read another chat's status and the latest entries of its record, from the Patch server — for a chat on ANY host, including one whose host is offline. Returns { chat_state, events, truncated }: chat_state has chatId, hostId, hostOnline, name, folder, chatStatus (the server's status: state such as idle, running, waiting_for_user, host_offline, failed, with any reason), status (lifecycle), pinned, model, lastUpdated, lastMessages (its latest 20 user and assistant messages: role, content, seq, ts), lastMessage (the latest assistant message), lastError and eventCount (how many entries the chat has ever had); events is the latest slice of the record (default 50, up to 200 via limit); truncated:true means older entries exist — call patch_history to paginate. Use to check what a sibling chat is doing without sending a message. Read-only, no summary pass. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
      inputSchema: {
        chatId: z.string().min(1).describe(CHAT_ID_PARAM),
        limit: z.number().int().positive().max(200).optional(),
      },
    },
    async ({ chatId, limit }) => {
      const params = new URLSearchParams();
      if (limit !== undefined) params.set('limit', String(limit));
      // Correlates a cross-host relay to this chat, and rate-limits it — the
      // target may not be local (spec/03 § Cross-chat tools).
      params.set('callerChatId', callerChatId);
      const qs = params.toString();
      const peeked = await uds<unknown>({
        method: 'GET',
        path: `/internal/peek/${encodeURIComponent(chatId)}${qs ? `?${qs}` : ''}`,
      });
      return toolResult(peeked);
    },
  );

  // ---- patch_send_to ------------------------------------------------------
  server.registerTool(
    'patch_send_to',
    {
      description:
        "Agent-to-agent. Deliver a message as a user-turn into another existing chat — on ANY registered host, not just this one — the recipient's agent processes it as if the human sent it. It is never refused for the chat being busy: mid-turn it queues behind the current turn and is delivered in order (the result says `queued: true`; `queued: false` means it started at once). Pass an idempotent localId if you want retries to dedupe. If the target chat is archived the call is refused and nothing is sent: archiving is deliberate and a message would restart the chat, so ask the user first and only then resend with confirmArchived: true.",
      inputSchema: {
        chatId: z.string().min(1).describe(CHAT_ID_PARAM),
        message: z.string().min(1),
        voicePrefix: z
          .string()
          .optional()
          .describe(
            'Tag prepended to the delivered turn to mark it as spoken input. Leave unset for ordinary text.',
          ),
        localId: z.string().min(1).max(128).optional(),
        confirmArchived: z
          .boolean()
          .optional()
          .describe('Set only after the user has agreed to wake an archived target chat.'),
        goal: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Arm a goal on the RECIPIENT chat (replaces any it has), judged by Patch's evaluator after each of its turns. Recipient must be on this host; otherwise the call is refused and nothing is sent.",
          ),
      },
    },
    async ({ chatId, message, voicePrefix, localId, goal, confirmArchived }) => {
      const body: Record<string, unknown> = { chatId, message, callerChatId };
      if (confirmArchived !== undefined) body['confirmArchived'] = confirmArchived;
      if (goal !== undefined) body['goal'] = goal;
      if (voicePrefix !== undefined) body['voicePrefix'] = voicePrefix;
      if (localId !== undefined) body['localId'] = localId;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/send-to', body });
      return toolResult(res);
    },
  );

  // ---- patch_send_back ----------------------------------------------------
  server.registerTool(
    'patch_send_back',
    {
      description:
        'Only callable from a SIDE BRANCH — a chat you were started as a side thread of another conversation, not a chat started directly. Posts your conclusion back into the parent track as a quiet row carrying a short summary the host generates from what you were asked and what you last said. Refused if you are not running on a side branch, or if this branch already sent back once.',
      inputSchema: {},
    },
    async () => {
      if (!callerBranchId) {
        throw new Error(
          'patch_send_back: this turn is not running on a side branch (NO FALLBACK — there is no parent to send back to)',
        );
      }
      const res = await uds<{ ok: boolean; error?: string }>({
        method: 'POST',
        path: '/internal/send-back',
        body: { chatId: callerChatId, branchId: callerBranchId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_doc_suggest ---------------------------------------------------
  server.registerTool(
    'patch_doc_suggest',
    {
      description:
        "Propose a tracked edit to a Markdown document open in Propose mode — rendered to the user as an accept/reject suggestion, never applied directly. Refused outright if the document is not in Propose mode (use Edit/Write in Change mode; use patch_doc_comment in Comment mode — no text tool reaches the document there). `find` must be an EXACT, CURRENTLY UNIQUE substring of the document, same contract Edit's old_string holds. `replace` is what it becomes if accepted — empty string for a pure deletion.",
      inputSchema: {
        path: z.string().min(1).describe("The document's path, relative to this chat's folder."),
        find: z.string().min(1),
        replace: z.string(),
      },
    },
    async (args: { path: string; find: string; replace: string }) => {
      const res = await uds<{ id: string; status: string }>({
        method: 'POST',
        path: '/internal/doc/suggest',
        body: { chatId: callerChatId, path: args.path, find: args.find, replace: args.replace },
      });
      return toolResult(res);
    },
  );

  // ---- patch_doc_comment ----------------------------------------------------
  server.registerTool(
    'patch_doc_comment',
    {
      description:
        "Leave a NEW comment thread on a Markdown document, anchored to a passage — available in every mode (it never touches the document's text). Use when you have something to say about a passage that doesn't call for patch_doc_suggest/Edit — a question, a flag, a note. `anchor` should be a short exact quote from the document.",
      inputSchema: {
        path: z.string().min(1).describe("The document's path, relative to this chat's folder."),
        anchor: z.string().describe('A short exact quote from the document this comment is about.'),
        text: z.string().min(1),
      },
    },
    async (args: { path: string; anchor: string; text: string }) => {
      const res = await uds<{ id: string }>({
        method: 'POST',
        path: '/internal/doc/comment',
        body: { chatId: callerChatId, path: args.path, anchor: args.anchor, text: args.text },
      });
      return toolResult(res);
    },
  );

  // ---- patch_doc_reply ------------------------------------------------------
  server.registerTool(
    'patch_doc_reply',
    {
      description:
        'Reply inside an EXISTING comment thread on a Markdown document — how you answer a comment the user left, which arrives as a "New comment" note naming the threadId. Available in every mode.',
      inputSchema: {
        path: z.string().min(1).describe("The document's path, relative to this chat's folder."),
        threadId: z.string().min(1),
        text: z.string().min(1),
      },
    },
    async (args: { path: string; threadId: string; text: string }) => {
      const res = await uds<{ id: string }>({
        method: 'POST',
        path: '/internal/doc/reply',
        body: { chatId: callerChatId, path: args.path, threadId: args.threadId, text: args.text },
      });
      return toolResult(res);
    },
  );

  // ---- patch_doc_convert ----------------------------------------------------
  server.registerTool(
    'patch_doc_convert',
    {
      description:
        "Convert a .docx in this chat's folder to the Markdown document editor — the same conversion opening the file in a surface triggers. The original .docx is left untouched; the converted .md lands beside it (same basename). Re-running this on a .docx that hasn't changed since the last conversion is a no-op (reused:true) rather than overwriting any edits made to the .md since. Returns `{mdPath, warnings, reused}` — `warnings` names anything that couldn't convert (tracked changes, embedded objects, multi-column layout), never silently dropped.",
      inputSchema: {
        path: z.string().min(1).describe("The .docx file's path, relative to this chat's folder."),
      },
    },
    async (args: { path: string }) => {
      const res = await uds<{ mdPath: string; warnings: string[]; reused: boolean }>({
        method: 'POST',
        path: '/internal/doc/convert',
        body: { chatId: callerChatId, path: args.path },
      });
      return toolResult(res);
    },
  );

  // ---- patch_doc_export -----------------------------------------------------
  server.registerTool(
    'patch_doc_export',
    {
      description:
        "Export a Markdown document this chat's folder holds to .docx, .pdf or .md — the agent-side equivalent of the editor's Download/Save as menu. Writes the exported file beside the .md (same basename, new extension) and returns `{path, warnings}` — `warnings` names anything the export couldn't carry over (e.g. an image it couldn't embed), never silently dropped. The file's bytes are NOT returned here (base64 would waste context on binary); read the result with a file tool if you need to inspect it, or just tell the user it's there.",
      inputSchema: {
        path: z.string().min(1).describe("The .md file's path, relative to this chat's folder."),
        format: z
          .enum(['docx', 'pdf', 'md'])
          .describe('Output format; the file is written beside the .md with this extension.'),
      },
    },
    async (args: { path: string; format: 'docx' | 'pdf' | 'md' }) => {
      const res = await uds<{ path: string; warnings: string[] }>({
        method: 'POST',
        path: '/internal/doc/export',
        body: { chatId: callerChatId, path: args.path, format: args.format },
      });
      return toolResult(res);
    },
  );

  // ---- patch_spawn --------------------------------------------------------
  server.registerTool(
    'patch_spawn',
    {
      description:
        "Create a brand-new persistent chat in a folder, optionally on ANOTHER host. Returns the new chatId and the host it was created on; a spawn the target host refuses (unknown folder, no model catalogue there) fails with that host's own reason, so a result you get back is a chat that really exists. Use when the user wants a new long-lived, user-visible chat as an artifact — not for work that should finish inside this turn. `host` is the hostId of the host to create it on (see patch_list_chats for which hosts chats live on); omitted means this host. `model` is optional — the target host picks its own last-used model. `account` is optional — the id or label of the stored Claude/ChatGPT account the chat starts on (see patch_list_accounts); omitted, the chat runs on whichever account is first in the shared order. An account the host does not hold is refused, never ignored.",
      inputSchema: {
        folder: z.string().min(1),
        host: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        prompt: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        account: z.string().min(1).optional(),
        goal: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Arm a goal on the NEW chat, judged by Patch's evaluator after each of its turns. Not allowed together with `host` naming another host.",
          ),
      },
    },
    async ({ folder, host, name, prompt, model, account, goal }) => {
      const body: Record<string, unknown> = { folder, callerChatId };
      if (goal !== undefined) body['goal'] = goal;
      if (host !== undefined) body['host'] = host;
      if (account !== undefined) body['account'] = account;
      if (model !== undefined) body['model'] = model;
      if (name !== undefined) body['name'] = name;
      if (prompt !== undefined) body['prompt'] = prompt;
      // A cross-host spawn blocks here until the NAMED host answers with
      // its own outcome. NO FALLBACK: a refusal (or an unanswered call) is a
      // tool ERROR naming the host, never a `created:'remote'` for a chat
      // that was never created — an agent orchestrating work on a chat that
      // does not exist is the worst possible failure mode.
      try {
        const res = await uds<{ chatId?: string; host?: string }>({
          method: 'POST',
          path: '/internal/spawn',
          body,
        });
        return toolResult(res);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          host !== undefined
            ? `patch_spawn on host ${host} failed, no chat was created: ${message}`
            : `patch_spawn failed, no chat was created: ${message}`,
        );
      }
    },
  );

  // ---- patch_list_accounts ------------------------------------------------
  server.registerTool(
    'patch_list_accounts',
    {
      description:
        "List the shared Claude and ChatGPT accounts every host draws from, in the order a chat with no account of its own tries them, with each backend's routing strategy. Each account has an `id` and a `label` — either is accepted as `account` on patch_spawn. Reordering is a CLI job (`patch accounts order`).",
      inputSchema: {},
    },
    async () => {
      const res = await uds<unknown>({ method: 'GET', path: '/internal/accounts' });
      return toolResult(res);
    },
  );

  // ---- patch_wake_me ------------------------------------------------------
  server.registerTool(
    'patch_wake_me',
    {
      description:
        'Schedule a DURABLE self-wake: the host delivers `message` back into THIS chat as a new turn after a delay, then you decide what to do (re-arm for a loop, or stop). You do NOT wait — call this and END your turn; the host owns the timer and survives restarts. Use for a self-rescheduling reminder/check loop (e.g. nag every 10 min until done). Provide exactly one of `in` (relative: "10m", "1h30m", "90s", or seconds) or `at` (absolute ISO 8601 — compute the user\'s local time yourself). Optional `notAfter` (ISO) voids the wake if it would fire past it. Re-calling REPLACES the pending wake (one per chat); the result says what was replaced. Check with `patch_wake_status` instead of re-arming. This is NOT a job (jobs fire an external schedule into a new chat) — a job is for a different or new chat, this is for re-invoking THIS one.',
      inputSchema: {
        message: z.string().min(1),
        in: z.union([z.string(), z.number()]).optional(),
        at: z.string().optional(),
        notAfter: z.string().optional(),
        belongsToGoal: z
          .boolean()
          .describe(
            "True if this belongs to the chat's goal, so the goal is not judged while it runs.",
          ),
      },
    },
    async ({ message, in: inDelay, at, notAfter, belongsToGoal }) => {
      const body: Record<string, unknown> = {
        chatId: callerChatId,
        message,
        ownedByGoal: belongsToGoal,
      };
      if (inDelay !== undefined) body['in'] = inDelay;
      if (at !== undefined) body['at'] = at;
      if (notAfter !== undefined) body['notAfter'] = notAfter;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/wake', body });
      return toolResult(res);
    },
  );

  // ---- patch_loop -----------------------------------------------------------
  server.registerTool(
    'patch_loop',
    {
      description:
        'Arm a DURABLE recurring self-wake: the host delivers `message` back into THIS chat as a new turn every `every`, forever — no need to re-arm it yourself each time (that is `patch_wake_me`; this is for the fixed-cadence case where the interval never changes). Same underlying timer as `patch_wake_me` — one pending wake per chat, arming a loop REPLACES any pending wake_me/loop and vice versa. `every` is a duration ("10m", "1h30m", "90s", or seconds) — by default the first fire is one `every` from now; set `startIn` (duration) or `startAt` (ISO 8601, at most one) to choose when it first fires, then every `every` thereafter. Optional `notAfter` (ISO 8601) stops the loop once a fire would land past it. Re-arming an identical loop (same message and cadence) keeps the existing schedule; a different one replaces it and the result reports what was replaced. Use `patch_wake_status` to check what is pending. Stop the loop with `patch_cancel_wake` — there is no separate stop tool.',
      inputSchema: {
        message: z.string().min(1),
        every: z.union([z.string(), z.number()]),
        startIn: z.union([z.string(), z.number()]).optional(),
        startAt: z.string().optional(),
        notAfter: z.string().optional(),
        belongsToGoal: z
          .boolean()
          .describe(
            "True if this belongs to the chat's goal, so the goal is not judged while it runs.",
          ),
      },
    },
    async ({ message, every, startIn, startAt, notAfter, belongsToGoal }) => {
      const body: Record<string, unknown> = {
        chatId: callerChatId,
        message,
        every,
        ownedByGoal: belongsToGoal,
      };
      if (startIn !== undefined) body['in'] = startIn;
      if (startAt !== undefined) body['at'] = startAt;
      if (notAfter !== undefined) body['notAfter'] = notAfter;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/wake', body });
      return toolResult(res);
    },
  );

  // ---- timers (patch_set_timer / update / cancel / list) -------------------
  // The same server-held store the voice's timer tools use; Patch counts down,
  // shows it and rings it on the user's devices. Refusals come back as the
  // tool's error with the reason ("no timer matches pasta").
  const timerCall = async (req: Record<string, unknown>) =>
    toolResult(await uds<unknown>({ method: 'POST', path: '/internal/timers', body: req }));
  const TIMER_WHICH =
    'Which timer: its label or id (from patch_list_timers). Empty when there is only one.';
  server.registerTool(
    'patch_set_timer',
    {
      description:
        'Start a timer ("ten minutes") or set an alarm (a clock time). Patch keeps it, shows it and rings it on the user\'s devices when it is done, whether or not this chat is still running. Give `seconds` for a timer or `at` for an alarm. This is for the user\'s own timers; to be woken yourself use patch_wake_me.',
      inputSchema: {
        seconds: z.number().positive().optional().describe('A timer: how long, in seconds.'),
        at: z
          .string()
          .optional()
          .describe(
            'An alarm: the time with its UTC offset, ISO 8601 (2026-12-01T07:00:00+00:00).',
          ),
        label: z.string().optional().describe('What it is for ("pasta").'),
      },
    },
    async ({ seconds, at, label }) => {
      let atMs: number | undefined;
      if (at !== undefined) {
        atMs = Date.parse(at);
        if (Number.isNaN(atMs)) throw new Error(`"${at}" is not a time.`);
      }
      return timerCall({
        action: 'set',
        ...(seconds !== undefined ? { seconds } : {}),
        ...(atMs !== undefined ? { at: atMs } : {}),
        ...(label !== undefined ? { label } : {}),
      });
    },
  );
  server.registerTool(
    'patch_update_timer',
    {
      description:
        'Change a timer: pause it, resume it, add or take off time, set the time left, or rename it. Give at least one change; several at once is fine. A timer that is already ringing cannot be changed: cancel it.',
      inputSchema: {
        timer: z.string().optional().describe(TIMER_WHICH),
        paused: z.boolean().optional().describe('true pauses it, false resumes it.'),
        addSeconds: z.number().optional().describe('Seconds to add; negative takes time off.'),
        setSeconds: z.number().positive().optional().describe('Make this the time left.'),
        label: z.string().optional().describe('A new name.'),
      },
    },
    async (args) => timerCall({ action: 'update', ...args }),
  );
  server.registerTool(
    'patch_cancel_timer',
    {
      description: 'Cancel a timer or alarm, or stop one that is ringing.',
      inputSchema: { timer: z.string().optional().describe(TIMER_WHICH) },
    },
    async (args) => timerCall({ action: 'cancel', ...args }),
  );
  server.registerTool(
    'patch_list_timers',
    {
      description:
        'The timers and alarms that are set, how long each has left, and which are paused or ringing. Read-only.',
      inputSchema: {},
    },
    async () => timerCall({ action: 'list' }),
  );

  // ---- screens (patch_list_screens / show_on_screen / update_screen / remove_from_screen) ----
  // A screen is a display set up in Settings. Patch keeps what each one shows;
  // a refusal comes back as the tool's error with the reason.
  const screenCall = async (req: Record<string, unknown>) =>
    toolResult(await uds<unknown>({ method: 'POST', path: '/internal/screens', body: req }));
  const SCREEN_WHICH =
    'Which screen: its name or id (from patch_list_screens). Empty when there is only one.';
  const PAGE_WHICH =
    'Which page: its id or title (from patch_list_screens). Empty when only one page is showing.';
  server.registerTool(
    'patch_list_screens',
    {
      description:
        "The screens the user has set up: each one's name and id, whether it is online, and the pages it is showing. Read-only.",
      inputSchema: {},
    },
    async () => screenCall({ action: 'list' }),
  );
  server.registerTool(
    'patch_show_on_screen',
    {
      description:
        "Put a page on a screen. `html` is a complete HTML page drawn in a plain box (a recipe, a chart, a full-page image: whatever you build); it runs sandboxed and cannot reach Patch. One page fills the screen; more become tabs the user can close. Timers and the clock are Patch's own, drawn over your page: do not draw them. Returns the page id for patch_update_screen and patch_remove_from_screen.",
      inputSchema: {
        screen: z.string().optional().describe(SCREEN_WHICH),
        title: z.string().describe("The name on the page's tab (60 characters at most)."),
        html: z.string().describe('The page, as HTML.'),
        fullscreen: z
          .boolean()
          .optional()
          .describe('true draws the page with no frame, filling the screen (an image, a poster).'),
      },
    },
    async (args) => screenCall({ action: 'show', ...args }),
  );
  server.registerTool(
    'patch_update_screen',
    {
      description:
        'Change a page already on a screen: replace its HTML, rename its tab, or switch full screen. Give at least one change.',
      inputSchema: {
        screen: z.string().optional().describe(SCREEN_WHICH),
        page: z.string().optional().describe(PAGE_WHICH),
        title: z.string().optional().describe('A new tab name.'),
        html: z.string().optional().describe('The new page, as HTML.'),
        fullscreen: z
          .boolean()
          .optional()
          .describe('Draw with no frame (true) or in the box (false).'),
      },
    },
    async (args) => screenCall({ action: 'update', ...args }),
  );
  server.registerTool(
    'patch_remove_from_screen',
    {
      description:
        'Take a page off a screen. With nothing left showing, the screen goes back to the clock.',
      inputSchema: {
        screen: z.string().optional().describe(SCREEN_WHICH),
        page: z.string().optional().describe(PAGE_WHICH),
      },
    },
    async (args) => screenCall({ action: 'remove', ...args }),
  );

  // ---- glance cards (patch_show_card / list_cards / dismiss_card) ----
  // A small note on idle screens ("Bins out tonight"); a scheduled job or any
  // chat can leave one. Tapping it dismisses it everywhere.
  const CARD_WHICH =
    'Which card: its id or text (from patch_list_cards). Empty when only one is showing.';
  server.registerTool(
    'patch_show_card',
    {
      description:
        'Leave a small glance card on the user\'s idle screens and in the app, e.g. "Bins out tonight". Use it for a short reminder they should notice in passing, not for anything that needs a page (use patch_show_on_screen). The user taps it to dismiss it, which dismisses it everywhere. Give `until` so it goes by itself when it stops being true. Returns the card id.',
      inputSchema: {
        text: z.string().describe('The note, a few words (120 characters at most).'),
        detail: z.string().optional().describe('A short line under it (300 characters at most).'),
        until: z
          .string()
          .optional()
          .describe(
            'When it expires, with its UTC offset, ISO 8601 (2026-12-04T22:00:00+00:00). Absent: it stays until dismissed.',
          ),
        screens: z
          .array(z.string())
          .optional()
          .describe(
            'The screens it is for, by name or id (from patch_list_screens). Absent: every screen.',
          ),
      },
    },
    async ({ text, detail, until, screens }) => {
      let untilMs: number | undefined;
      if (until !== undefined) {
        untilMs = Date.parse(until);
        if (Number.isNaN(untilMs)) throw new Error(`"${until}" is not a time.`);
      }
      return screenCall({
        action: 'show_card',
        text,
        ...(detail !== undefined ? { detail } : {}),
        ...(untilMs !== undefined ? { until: untilMs } : {}),
        ...(screens !== undefined ? { screens } : {}),
      });
    },
  );
  server.registerTool(
    'patch_list_cards',
    {
      description:
        'The glance cards showing now, with where each is and when it expires. Read-only.',
      inputSchema: {},
    },
    async () => screenCall({ action: 'list_cards' }),
  );
  server.registerTool(
    'patch_dismiss_card',
    {
      description: 'Take a glance card down, everywhere.',
      inputSchema: { card: z.string().optional().describe(CARD_WHICH) },
    },
    async (args) => screenCall({ action: 'dismiss_card', ...args }),
  );

  // ---- the TV (patch_tv_*) ----
  // The TV is a screen that can also be driven: what is on, open an app, play
  // and pause, a note, and its bedtime. Bedtime refusals come back as the reason.
  const TV_WHICH =
    'Which TV: its name or id (from patch_list_screens). Empty when there is only one.';
  server.registerTool(
    'patch_tv_status',
    {
      description:
        'What is on the TV: the app, playing or paused, and the title when known. Read-only.',
      inputSchema: { tv: z.string().optional().describe(TV_WHICH) },
    },
    async ({ tv }) => screenCall({ action: 'tv_status', ...(tv ? { screen: tv } : {}) }),
  );
  server.registerTool(
    'patch_tv_open',
    {
      description:
        "Open an app on the TV by name, or a link (YouTube links open straight to the video). Refused during the TV's bedtime unless the PIN has been entered on the TV that night.",
      inputSchema: {
        tv: z.string().optional().describe(TV_WHICH),
        target: z.string().describe('An app name, or a link.'),
      },
    },
    async ({ tv, target }) =>
      screenCall({ action: 'tv_open', target, ...(tv ? { screen: tv } : {}) }),
  );
  server.registerTool(
    'patch_tv_control',
    {
      description:
        "Control the TV: play, pause, seek (seconds from the start), volume (0 to 100), standby, wake. Play and wake are refused during the TV's bedtime unless the PIN has been entered on the TV that night.",
      inputSchema: {
        tv: z.string().optional().describe(TV_WHICH),
        command: z
          .enum(['play', 'pause', 'seek', 'volume', 'standby', 'wake'])
          .describe('What to do. seek and volume need a value.'),
        value: z.number().optional().describe('Seconds for seek; 0 to 100 for volume.'),
      },
    },
    async ({ tv, command, value }) =>
      screenCall({
        action: 'tv_control',
        command,
        ...(value !== undefined ? { value } : {}),
        ...(tv ? { screen: tv } : {}),
      }),
  );
  server.registerTool(
    'patch_tv_show',
    {
      description:
        "Put a note (`note`) or a page (`html`, as patch_show_on_screen) on the TV's screen, filling it. It is a screen page: remove it with patch_remove_from_screen.",
      inputSchema: {
        tv: z.string().optional().describe(TV_WHICH),
        title: z.string().optional().describe("The page's tab name."),
        note: z.string().optional().describe('The words to show, large.'),
        html: z.string().optional().describe('A complete HTML page, instead of a note.'),
        fullscreen: z.boolean().optional().describe('Default true on the TV.'),
      },
    },
    async ({ tv, ...rest }) =>
      screenCall({ action: 'tv_show', ...rest, ...(tv ? { screen: tv } : {}) }),
  );
  server.registerTool(
    'patch_tv_limits',
    {
      description:
        "Read the TV's bedtime, or change it with bedtimeStart and/or bedtimeEnd (HH:MM, the account's time zone). At bedtime the TV goes to standby and a woken TV asks for a PIN.",
      inputSchema: {
        bedtimeStart: z.string().optional(),
        bedtimeEnd: z.string().optional(),
      },
    },
    async (args) => screenCall({ action: 'tv_limits', ...args }),
  );

  // ---- patch_watch_webhook ------------------------------------------------
  server.registerTool(
    'patch_watch_webhook',
    {
      description:
        'Wake THIS chat when a webhook fires: each matching delivery arrives here as a new turn carrying the payload. You do NOT wait — call this and END your turn. Without `jobId` it creates a new hook for this watch (the result gives `hookPath` and a bearer `secret`; the full URL is the server URL plus the path, see `patch hooks list`). With `jobId` it taps an existing webhook job: that job keeps doing what it does and this chat is ALSO sent each delivery it accepts. `filter` is JSONata over `{ payload, now }`. `until` (ISO 8601) or `for` ("2h", "90m") ends the watch; it also ends when this chat is archived. List with `patch_watch_webhook_list`, end early with `patch_watch_webhook_cancel`. Not for processes or files (that is `patch_watch`) and not for time (that is `patch_wake_me`).',
      inputSchema: {
        jobId: z.string().optional(),
        filter: z.string().optional(),
        message: z.string().optional(),
        until: z.string().optional(),
        for: z.union([z.string(), z.number()]).optional(),
      },
    },
    async ({ jobId, filter, message, until, for: forDur }) => {
      const body: Record<string, unknown> = { chatId: callerChatId };
      if (jobId !== undefined) body['jobId'] = jobId;
      if (filter !== undefined) body['filter'] = filter;
      if (message !== undefined) body['message'] = message;
      if (until !== undefined) body['until'] = until;
      if (forDur !== undefined) body['for'] = forDur;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/webhook-watch', body });
      return toolResult(res);
    },
  );

  // ---- patch_watch_webhook_list -------------------------------------------
  server.registerTool(
    'patch_watch_webhook_list',
    {
      description:
        "List this chat's webhook watches: id, the hook it listens on, filter and expiry.",
      inputSchema: {},
    },
    async () => {
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/webhook-watch?chatId=${encodeURIComponent(callerChatId)}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_watch_webhook_cancel -----------------------------------------
  server.registerTool(
    'patch_watch_webhook_cancel',
    {
      description:
        "End one of this chat's webhook watches by id (from `patch_watch_webhook` or `patch_watch_webhook_list`). A hook created for the watch stops existing with it.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/webhook-watch/cancel',
        body: { chatId: callerChatId, id },
      });
      return toolResult(res);
    },
  );

  // ---- patch_wake_status --------------------------------------------------
  server.registerTool(
    'patch_wake_status',
    {
      description:
        "Read this chat's pending self-wake or loop (next fire time, cadence, cutoff) without changing it. `pending` is null if none. Use this to confirm a loop is armed instead of re-calling patch_loop.",
      inputSchema: {},
    },
    async () => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/wake/status',
        body: { chatId: callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_cancel_wake --------------------------------------------------
  server.registerTool(
    'patch_cancel_wake',
    {
      description:
        "Cancel this chat's pending self-wake — a one-shot `patch_wake_me` OR a `patch_loop` (stop the loop). No-op if none is pending. Use when the reminder condition is satisfied and you should stop nagging.",
      inputSchema: {},
    },
    async () => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/wake/cancel',
        body: { chatId: callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_goal_set -------------------------------------------------------
  server.registerTool(
    'patch_goal_set',
    {
      description:
        "Set THIS chat's goals — the same mechanism the goal editor and `/goal <condition>` set from " +
        'the composer. One set per chat; calling this again REPLACES whatever goals were set before. ' +
        'Each goal is text, and a goal with `items` is a checklist whose items are the definition of done; ' +
        'goals run in order, each starting when the one before is met. When the chat has stopped, ' +
        "Patch's own judge marks the current goal's items against the conversation: work left continues " +
        'with its reason as guidance, and when every item is done the next goal starts. Unlike the composer ' +
        'command, calling this tool does NOT also send the text as a turn — it only arms the judge, since ' +
        'you are already mid-conversation. Visible to the user the whole time, in a row above the chat. ' +
        '`strictness` is how far the judge goes (default: the account setting); `remindEvery` restates the ' +
        'goal to you every N turns or minutes; `checkInEvery` has the judge also say whether the work is on ' +
        'track every N turns or minutes (off track is told to the agent, so it corrects course without the user).',
      inputSchema: {
        goals: z
          .array(
            z.object({
              text: z.string().min(1),
              items: z.array(z.string().min(1)).max(200).optional(),
            }),
          )
          .min(1)
          .max(50),
        strictness: z.enum(['trust', 'review', 'full']).optional(),
        remindEvery: z
          .object({ unit: z.enum(['turns', 'minutes']), n: z.number().int().min(1).max(10000) })
          .optional(),
        checkInEvery: z
          .object({ unit: z.enum(['turns', 'minutes']), n: z.number().int().min(1).max(10000) })
          .optional(),
      },
    },
    async ({ goals, strictness, remindEvery, checkInEvery }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/goal',
        body: {
          chatId: callerChatId,
          goals,
          ...(strictness !== undefined ? { strictness } : {}),
          ...(remindEvery !== undefined ? { remindEvery } : {}),
          ...(checkInEvery !== undefined ? { checkInEvery } : {}),
        },
      });
      return toolResult(res);
    },
  );

  // ---- patch_goal_get -------------------------------------------------------
  server.registerTool(
    'patch_goal_get',
    {
      description:
        "Read THIS chat's goals: each goal's checklist with the judge's marks and notes (open, done, " +
        'needs_you), which goal is current, and the phase (working, needs_you, waiting, paused, met, ' +
        'impossible). `null` if no goal has ever been set on this chat.',
      inputSchema: {},
    },
    async () => {
      const params = new URLSearchParams({ chatId: callerChatId });
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/goal?${params.toString()}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_goal_appeal ----------------------------------------------------
  server.registerTool(
    'patch_goal_appeal',
    {
      description:
        "Dispute the goal judge's mark on one item of THIS chat's current goal. Name the item (its id is in " +
        'patch_goal_get), say which mark you think is right (done, needs_you or open), argue why, and give ' +
        'evidence the judge can check itself: a step of a skill you are following (for example one that ' +
        'says to stop and confirm with the user), a message from the user, a file, or a tool result. The ' +
        'judge reads the evidence itself and answers your appeal specifically, accepting or rejecting with ' +
        'a reason; you get that reply back. If it accepts, the item takes that mark. If it rejects, carry ' +
        'on, or appeal again with better evidence. Use it when you think the mark is wrong, not to avoid ' +
        'work you can do yourself.',
      inputSchema: {
        itemId: z.string().min(1).describe('The id of the item whose mark you dispute.'),
        mark: z.enum(['open', 'done', 'needs_you']).describe('The mark you say is right.'),
        argument: z.string().min(1).describe('Why that mark is right and the ruling is not.'),
        evidence: z
          .array(
            z.object({
              kind: z
                .enum(['skill_step', 'user_message', 'file', 'tool_result'])
                .describe('What sort of evidence this is.'),
              where: z
                .string()
                .min(1)
                .describe(
                  'Where the judge finds it: the skill and step, the message, the file path, the tool call.',
                ),
              quote: z.string().min(1).optional().describe('The exact words, when it is text.'),
            }),
          )
          .min(1),
      },
    },
    async ({ itemId, mark, argument, evidence }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/goal/appeal',
        body: { chatId: callerChatId, itemId, mark, argument, evidence },
      });
      return toolResult(res);
    },
  );

  // ---- patch_watch ----------------------------------------------------------
  server.registerTool(
    'patch_watch',
    {
      description:
        'Run a command as a DURABLE background task the host itself owns — the replacement for ' +
        "Bash's `run_in_background` (disabled: see the tool-call denial for why). Spawns " +
        '`command` as a detached process the host holds a real pid for, persists it, and returns ' +
        'immediately with `{ taskId }` — it does NOT block this turn. The host polls it in the ' +
        'background and, once it exits (or, with `wakeOnMatch`, whenever an output line matches), delivers a `[watch]`-prefixed message into THIS chat as a new ' +
        'turn (survives a host restart either way — the task keeps running and is re-attached). Use ' +
        'for anything that takes longer than you want to wait: a build, a long test run, a download. ' +
        "Every line the command prints is its progress: the last one shows in the user's task strip, so print short status lines. " +
        'A `timeoutSec` is required, and every hour you are sent a check-in asking whether it is still working as intended. ' +
        "`cwd` defaults to this chat's own folder.",
      inputSchema: {
        command: z.string().min(1),
        description: z
          .string()
          .min(1)
          .describe(
            'Short human label for what this task is, shown in patch_watch_list and the chat.',
          ),
        timeoutSec: z
          .number()
          .int()
          .positive()
          .describe(
            'REQUIRED maximum run time in seconds. The host kills the task when it is exceeded. Pick a realistic ceiling, not a huge one.',
          ),
        checkInMinutes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            'How often, in minutes, you are sent a check-in while this runs. Omit for the default (an hour). A long wait warrants a longer interval, e.g. a 10-hour wait every 5 hours.',
          ),
        wakeOnMatch: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Regular expression. While the command keeps running, each complete output line matching it wakes this chat with a `[watch]` message carrying the matching lines (batched per few seconds). For a monitor that stays up after an alert, e.g. "^GUARD:". The normal exit message still arrives when it ends. Omit to be woken only on exit.',
          ),
        rerunOnReboot: z
          .boolean()
          .optional()
          .describe(
            'Default true: if the machine reboots while this runs, the host starts the same command again (same cwd, remaining timeout) and tells you in one line. Set false when running the command twice is not safe.',
          ),
        cwd: z.string().min(1).optional(),
        belongsToGoal: z
          .boolean()
          .describe(
            "True if this belongs to the chat's goal, so the goal is not judged while it runs.",
          ),
      },
    },
    async ({
      command,
      description,
      timeoutSec,
      checkInMinutes,
      wakeOnMatch,
      rerunOnReboot,
      cwd,
      belongsToGoal,
    }) => {
      const body: Record<string, unknown> = {
        chatId: callerChatId,
        command,
        description,
        timeoutSec,
        ownedByGoal: belongsToGoal,
        ...(checkInMinutes !== undefined ? { checkInSec: checkInMinutes * 60 } : {}),
        ...(wakeOnMatch !== undefined ? { wakeOnMatch } : {}),
        ...(rerunOnReboot !== undefined ? { rerunOnReboot } : {}),
      };
      if (cwd !== undefined) body['cwd'] = cwd;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/watch', body });
      return toolResult(res);
    },
  );

  // ---- patch_watch_list -----------------------------------------------------
  server.registerTool(
    'patch_watch_list',
    {
      description:
        'List every background task THIS chat has running or recently finished — each with its ' +
        'taskId, description, command, status, startedAt, and endedAt/exitCode where it has ended. ' +
        'Use to check on work started with patch_watch without reading its full output.',
      inputSchema: {},
    },
    async () => {
      const params = new URLSearchParams({ chatId: callerChatId });
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/watch?${params.toString()}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_watch_output -----------------------------------------------------
  server.registerTool(
    'patch_watch_output',
    {
      description:
        "Read a patch_watch task's combined stdout+stderr. Pass `tail` to get only the last N lines " +
        'of a long-running task instead of the whole thing.',
      inputSchema: {
        taskId: z.string().min(1).describe('The taskId returned by patch_watch.'),
        tail: z.number().int().positive().optional(),
      },
    },
    async ({ taskId, tail }) => {
      const params = new URLSearchParams({ chatId: callerChatId });
      if (tail !== undefined) params.set('tail', String(tail));
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/watch/${encodeURIComponent(taskId)}/output?${params.toString()}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_watch_stop -----------------------------------------------------
  server.registerTool(
    'patch_watch_stop',
    {
      description:
        'Kill a running patch_watch task outright (its whole process group). Idempotent: stopping an ' +
        'already-ended task returns `stopped: false` rather than erroring.',
      inputSchema: { taskId: z.string().min(1).describe('The taskId returned by patch_watch.') },
    },
    async ({ taskId }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: `/internal/watch/${encodeURIComponent(taskId)}/stop`,
        body: { chatId: callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_agent --------------------------------------------------------
  server.registerTool(
    'patch_agent',
    {
      description:
        'Run a scoped sub-task in a Patch-owned child agent. This is the standard subagent tool: ' +
        'the child is invisible outside this chat, inherits this folder/model by default, and its ' +
        'full result returns directly to this parent rather than through patch_send_to. By default ' +
        'the call waits and returns { id, label, status, reply }. Set background: true to return ' +
        'immediately with { id, label }; Patch keeps the child durable and delivers its final result ' +
        'back into this parent when it settles. Multiple calls may run in parallel. Use patch_spawn ' +
        'for an independent user-visible chat and patch_send_to for an existing independent chat. ' +
        "The child follows this chat's account lock, else the shared account order (failing over " +
        'when an account is spent); `account` locks it to one account instead (see ' +
        'patch_list_accounts). A waited result names the account the child ran on. ' +
        'Agents will deliver a final report when complete.',
      inputSchema: {
        prompt: z.string().min(1),
        title: z
          .string()
          .min(1)
          .max(60)
          .optional()
          .describe(
            'Short name (a few words) shown in the chat for this agent and its result. Always give one.',
          ),
        model: z.string().min(1).optional(),
        folder: z.string().min(1).optional(),
        account: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Id or label of the stored account to lock the child to (see patch_list_accounts). An account this machine does not hold is refused.',
          ),
        disallowedTools: z
          .array(z.string().min(1))
          .optional()
          .describe('Tool names the child agent must not be allowed to use.'),
        background: z.boolean().optional(),
      },
    },
    async ({ prompt, title, model, folder, account, disallowedTools, background }, extra) => {
      const body: Record<string, unknown> = {
        chatId: callerChatId,
        prompt,
        wait: background !== true,
      };
      const callId = extra._meta?.['claudecode/toolUseId'];
      if (typeof callId === 'string' && callId !== '') body['callId'] = callId;
      if (title !== undefined) body['title'] = title;
      if (model !== undefined) body['model'] = model;
      if (folder !== undefined) body['folder'] = folder;
      if (account !== undefined) body['account'] = account;
      if (disallowedTools !== undefined) body['disallowedTools'] = disallowedTools;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/delegate', body });
      return toolResult(res);
    },
  );

  // ---- patch_browser_open ---------------------------------------------------
  server.registerTool(
    'patch_browser_open',
    {
      description:
        'Open a URL in a REAL browser on this host (Chrome/Chromium, never headless, a normal fingerprint with no automation flags) and return a tabId for the other patch_browser_* tools. If the page has not finished loading after 30 seconds (a bot check such as "verify you are human"), the tab is kept and the result carries `loading: true` — hand the tab to the user with patch_browser_handoff rather than retrying. `profile` (default "logged-in") picks which cookies it carries: "logged-in" is the ONE persistent profile shared by every chat on this host, so a site logged into once stays logged in; "logged-out" is a throwaway profile with no cookies, for a task that must run signed out. Fails clearly, with no fallback to another browser, if the host has no browser component installed. This is the entry point to the browser: the rest of the patch_browser_* tools (read, click, type, navigate, screenshot, …) are switched on for the session by the first successful call here. Use patch_browser_read next to see the page. The user can watch any tab live and take it over at any time: while they drive it your patch_browser_* calls on that tab wait, and when they hand it back the call that waited fails with `user_was_driving` — read the page again before acting, because they may have changed it.',
      inputSchema: {
        url: z.string().min(1),
        profile: z.enum(['logged-in', 'logged-out']).optional(),
      },
    },
    async ({ url, profile }) => {
      const body: Record<string, unknown> = { chatId: callerChatId, url };
      if (profile !== undefined) body['profile'] = profile;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/browser/open', body });
      enableBrowserTools();
      return toolResult(res);
    },
  );

  // ---- patch_browser_read ----------------------------------------------------
  server.registerTool(
    'patch_browser_read',
    {
      description:
        'Read the tab\'s page. `mode` "snapshot" (default): title, url, and a flat list of every visible interactive element (links, buttons, form fields, headings) across iframes and open shadow DOM, each with a `ref` — pass that ref to patch_browser_click/_type/_fill_form/_select/_upload/_interact. Refs are stable: an element keeps its ref across reads and a ref only stops resolving when the element leaves the page. "text": the page\'s whole visible text (or only the element at `ref`), not cut to a label. "structured": headings, tables (headers + rows), lists, links and the article body as data. "accessibility": the browser\'s accessibility tree. Output over `maxChars` (default 50000) is cut and flagged `truncated`. `notices` tells you once if the tab crashed or its browser closed and was reopened; `fileChooserOpen` means a file chooser is waiting for patch_browser_upload.',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        mode: z.enum(['snapshot', 'text', 'structured', 'accessibility']).optional(),
        ref: z
          .string()
          .min(1)
          .optional()
          .describe('Limit "text" or "accessibility" to this element.'),
        maxChars: z.number().int().min(100).max(500000).optional(),
      },
    },
    async ({ tabId, mode, ref, maxChars }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/read',
        body: definedOnly({ tabId, mode, ref, maxChars }),
      });
      return toolResult(res);
    },
  );

  // ---- patch_browser_click ---------------------------------------------------
  server.registerTool(
    'patch_browser_click',
    {
      description:
        'Click the element at `ref` (from patch_browser_read) with a real mouse event. Ask the user first before a click that is irreversible — submitting a payment, sending a message, placing an order, deleting something.',
      inputSchema: { tabId: z.string().min(1).describe(TAB_ID_PARAM), ref: z.string().min(1) },
    },
    async ({ tabId, ref }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/click',
        body: { tabId, ref },
      });
      return toolResult(res);
    },
  );

  // ---- patch_browser_type ----------------------------------------------------
  server.registerTool(
    'patch_browser_type',
    {
      description:
        'Type `text` into the element at `ref` as real keystrokes, human-paced — not a value set directly. `submit` (default false) presses Enter afterwards. Ask the user first before typing and submitting something irreversible (e.g. sending a message).',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        ref: z.string().min(1),
        text: z.string(),
        submit: z.boolean().optional(),
      },
    },
    async ({ tabId, ref, text, submit }) => {
      const body: Record<string, unknown> = { tabId, ref, text };
      if (submit !== undefined) body['submit'] = submit;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/browser/type', body });
      return toolResult(res);
    },
  );

  // ---- patch_browser_fill_form ------------------------------------------------
  server.registerTool(
    'patch_browser_fill_form',
    {
      description:
        'Fill several fields of a form in one call: `fields` is a list of `{ref, value}` from patch_browser_read\'s snapshot. Handles text inputs, checkboxes/radios ("true"/"false") and <select>s. Does NOT submit the form — call patch_browser_click on the submit button after, and ask the user first if submitting is irreversible (a payment, a booking, a message).',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        fields: z.array(z.object({ ref: z.string().min(1), value: z.string() })).min(1),
      },
    },
    async ({ tabId, fields }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/fill_form',
        body: { tabId, fields },
      });
      return toolResult(res);
    },
  );

  // ---- patch_browser_select ---------------------------------------------------
  server.registerTool(
    'patch_browser_select',
    {
      description:
        "Set a <select> at `ref` (from patch_browser_read) to `value` (an option's value or visible text).",
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        ref: z.string().min(1),
        value: z.string(),
      },
    },
    async ({ tabId, ref, value }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/select',
        body: { tabId, ref, value },
      });
      return toolResult(res);
    },
  );

  // ---- patch_browser_upload ---------------------------------------------------
  server.registerTool(
    'patch_browser_upload',
    {
      description:
        'Attach one or more local files (absolute paths on THIS host). `ref` (from patch_browser_read) may be a file input, or the button that opens a file chooser — it is clicked and the chooser filled. Omit `ref` when a click you already made opened a chooser (patch_browser_read says `fileChooserOpen`).',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        ref: z.string().min(1).optional(),
        filePaths: z
          .array(z.string().min(1))
          .min(1)
          .describe('Absolute paths of the files to attach, on this host.'),
      },
    },
    async ({ tabId, ref, filePaths }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/upload',
        body: definedOnly({ tabId, ref, filePaths }),
      });
      return toolResult(res);
    },
  );

  // ---- patch_browser_screenshot ------------------------------------------------
  server.registerTool(
    'patch_browser_screenshot',
    {
      description:
        "A PNG screenshot of the tab's viewport, to see what patch_browser_read's text cannot (layout, an image, a captcha/bot check). `ref` shoots just that element; `fullPage` shoots the whole scrollable page.",
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        ref: z.string().min(1).optional(),
        fullPage: z.boolean().optional(),
      },
    },
    async ({ tabId, ref, fullPage }) => {
      const res = await uds<{ data: string; mimeType: string }>({
        method: 'POST',
        path: '/internal/browser/screenshot',
        body: definedOnly({ tabId, ref, fullPage }),
      });
      return { content: [{ type: 'image' as const, data: res.data, mimeType: res.mimeType }] };
    },
  );

  // ---- patch_browser_mouse ----------------------------------------------------
  server.registerTool(
    'patch_browser_mouse',
    {
      description:
        'Act at pixel coordinates, the way a person looks at the screen and points: for canvases, maps, custom widgets, drag and drop and wheel scrolling, where patch_browser_read has no ref to give. Coordinates are in the screenshot you were last shown (x right, y down from its top-left). `action`: click, double_click, right_click, move (hover), drag (x,y to toX,toY), scroll (wheel at x,y by scrollX/scrollY pixels, positive = down/right). Returns a fresh screenshot of the result, so you can see what happened without another call. Prefer patch_browser_click with a ref when the element has one. Ask the user first before a click that is irreversible.',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        action: z.enum(['click', 'double_click', 'right_click', 'move', 'drag', 'scroll']),
        x: z.number(),
        y: z.number(),
        toX: z.number().optional().describe('drag destination x'),
        toY: z.number().optional().describe('drag destination y'),
        scrollX: z.number().optional(),
        scrollY: z.number().optional(),
      },
    },
    async ({ tabId, ...rest }) => {
      const body: Record<string, unknown> = { chatId: callerChatId, tabId };
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) body[k] = v;
      const res = await uds<{ data: string; mimeType: string; width: number; height: number }>({
        method: 'POST',
        path: '/internal/browser/mouse',
        body,
      });
      return screenshotResult(res);
    },
  );

  // ---- patch_browser_key ------------------------------------------------------
  server.registerTool(
    'patch_browser_key',
    {
      description:
        'Press keys into whatever has focus, in order: key names ("Enter", "Tab", "Escape", "ArrowDown", "PageDown", "a") or chords ("Control+a", "Shift+Tab", "Meta+c"). Use after patch_browser_mouse focuses something, or for shortcuts and navigation keys patch_browser_type cannot send. Returns a fresh screenshot of the result. Ask the user first before a key press that is irreversible (Enter on a payment or send).',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        keys: z.array(z.string().min(1)).min(1),
      },
    },
    async ({ tabId, keys }) => {
      const res = await uds<{ data: string; mimeType: string; width: number; height: number }>({
        method: 'POST',
        path: '/internal/browser/key',
        body: { chatId: callerChatId, tabId, keys },
      });
      return screenshotResult(res);
    },
  );

  // ---- patch_browser_handoff --------------------------------------------------
  server.registerTool(
    'patch_browser_handoff',
    {
      description:
        'Hand a browser tab to the user so THEY can do what you must not or cannot: type a password, pass 2FA, solve a captcha, approve an OAuth consent screen. The user sees the tab live in this chat, clicks and types into it, and taps Done; this call blocks until they do (or decline, or `timeoutSeconds` passes, default 600) and returns { outcome: done|cancelled|timeout|tab_closed|callback, url }. What they see and type is NEVER shown to you, and `url` has its query and fragment removed. While the hand-off is open every other patch_browser_* tool refuses that tab. Afterwards call patch_browser_read to see where the page ended up. For an OAuth flow whose redirect is http://localhost:<port>/…, pass that port as `callbackPort` (the process listening on it must already be running on this host): the redirect is delivered to it for you without you ever seeing the authorization code, and the hand-off ends with outcome `callback`. `reason` is shown to the user — say plainly what they need to do. To let the user LOOK at a page for review (a local app on this headless host, say) set `share: true`: the call returns at once with { shared, handoffId, url }, the tab stays open to them with no timeout, you keep full use of the tab and see its content as usual, and their feedback arrives as ordinary chat messages. It ends when they close the view or the tab closes; do not combine with `callbackPort` or `timeoutSeconds`.',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        reason: z.string().min(1),
        callbackPort: z.number().int().min(1).max(65535).optional(),
        timeoutSeconds: z.number().int().min(10).max(3600).optional(),
        share: z.boolean().optional(),
      },
    },
    async ({ tabId, reason, callbackPort, timeoutSeconds, share }) => {
      const body: Record<string, unknown> = { chatId: callerChatId, tabId, reason };
      if (callerBranchId !== undefined) body['branchId'] = callerBranchId;
      if (share !== undefined) body['share'] = share;
      if (callbackPort !== undefined) body['callbackPort'] = callbackPort;
      if (timeoutSeconds !== undefined) body['timeoutSeconds'] = timeoutSeconds;
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/handoff',
        body,
      });
      return toolResult(res);
    },
  );

  // ---- The rest of the agent browser ------------------------------------------
  const browserTool = (
    name: string,
    description: string,
    route: string,
    inputSchema: Record<string, z.ZodTypeAny>,
  ): void => {
    server.registerTool(
      name,
      { description, inputSchema },
      async (args: Record<string, unknown>) => {
        const res = await uds<unknown>({
          method: 'POST',
          path: `/internal/browser/${route}`,
          body: definedOnly(args),
        });
        return toolResult(res);
      },
    );
  };
  const tabIdArg = z.string().min(1).describe(TAB_ID_PARAM);
  const refArg = z.string().min(1).describe('A ref from patch_browser_read.');

  browserTool(
    'patch_browser_navigate',
    'Move an EXISTING tab: `goto` a url, go `back` or `forward` in its history, or `reload`. Returns { title, url, status? }. patch_browser_open is for a new tab; this keeps the tab, its cookies and its place in the tab list. Call patch_browser_read after.',
    'navigate',
    {
      tabId: tabIdArg,
      action: z
        .enum(['goto', 'back', 'forward', 'reload'])
        .describe('goto needs url; the rest move through history or reload.'),
      url: z.string().min(1).optional().describe('Required for goto.'),
    },
  );
  browserTool(
    'patch_browser_switch_tab',
    'Bring a tab to the front, as a person clicks its tab. A link that opens a new tab (target=_blank, window.open) appears in patch_browser_tabs on its own, with `openerTabId`; switch to it, or just use its tabId directly.',
    'switch_tab',
    { tabId: tabIdArg },
  );
  browserTool(
    'patch_browser_wait',
    'Wait for the page instead of guessing: `text` to appear, `textGone` to vanish, a CSS `selector` to reach `state` (default visible), a `ref` to leave the page (or reach `state`), the address to contain `url`, the network to go idle (`networkIdle`), or a plain pause `ms` (max 30000). Several conditions are waited for in turn. Fails clearly after `timeoutMs` (default 30000, max 120000) — a timeout means the thing did not happen, so look at the page rather than retrying blindly.',
    'wait',
    {
      tabId: tabIdArg,
      text: z.string().min(1).optional(),
      textGone: z.string().min(1).optional(),
      selector: z.string().min(1).optional(),
      state: z.enum(['visible', 'hidden', 'attached', 'detached']).optional(),
      ref: z.string().min(1).optional(),
      url: z.string().min(1).optional(),
      networkIdle: z.boolean().optional(),
      ms: z.number().int().min(0).max(30000).optional(),
      timeoutMs: z.number().int().min(100).max(120000).optional(),
    },
  );
  browserTool(
    'patch_browser_interact',
    'What a person does besides click and type. Name the element with `ref` (from patch_browser_read) or, for something with no ref such as a paragraph or a drop zone, a CSS `selector`. `action`: hover, scroll_to (scroll it into view), drag (onto `toRef` / `toSelector`, real mouse drag and drop), press (focus it, then press `keys` — names or chords like "Enter", "Control+a"), select_text (`text` selects just that substring, else all of the element), copy / paste (Ctrl/Cmd+C / +V on whatever has focus), clipboard_read, clipboard_write (`text`; the page must be https or localhost). Ask the user first before anything irreversible.',
    'interact',
    {
      tabId: tabIdArg,
      action: z.enum([
        'hover',
        'scroll_to',
        'drag',
        'press',
        'select_text',
        'copy',
        'paste',
        'clipboard_read',
        'clipboard_write',
      ]),
      ref: refArg.optional(),
      selector: z
        .string()
        .min(1)
        .optional()
        .describe('CSS selector, for an element that has no ref.'),
      toRef: refArg.optional().describe('drag: the element to drop onto.'),
      toSelector: z.string().min(1).optional().describe('drag: CSS selector of the drop target.'),
      keys: z.array(z.string().min(1)).optional().describe('press: key names or chords.'),
      text: z
        .string()
        .optional()
        .describe('select_text: the substring; clipboard_write: the text.'),
    },
  );
  browserTool(
    'patch_browser_dialog',
    'alert/confirm/prompt/beforeunload boxes never block the tab: an alert (and a beforeunload) is accepted, and a confirm or prompt you did not arm is DECLINED. To answer one yes, call this with `accept: true` (and `promptText` for a prompt) BEFORE the action that opens it; it answers the next one only. With no `accept` it just returns every dialog this tab has shown ({ type, message, handled, auto }) — check it after any action that might have raised one.',
    'dialog',
    {
      tabId: tabIdArg,
      accept: z.boolean().optional(),
      promptText: z.string().optional(),
    },
  );
  browserTool(
    'patch_browser_downloads',
    'Files the browser downloaded, saved on THIS host: { filename, path, bytes, state: saving|done|failed }. Give `tabId` for one tab or omit it for all. `waitSeconds` waits for downloads still saving. Open the `path` with your ordinary file tools.',
    'downloads',
    {
      tabId: z.string().min(1).optional().describe(TAB_ID_PARAM),
      waitSeconds: z.number().int().min(0).max(120).optional(),
    },
  );
  browserTool(
    'patch_browser_state',
    'Cookies and localStorage of the tab\'s browser profile, e.g. to sign in with a saved session. `action`: get (cookies + localStorage origins, optionally only `domain`; the values ARE returned to you), set (`cookies`, `origins` [{origin, localStorage:[{name,value}]}], and/or `localStorage` {key:value} for the page\'s own origin), save (write the whole state to `path` on this host, mode 600 — returns only counts, so secrets stay out of the conversation), load (apply a state file from `path`), clear (`cookies` and/or `localStorage`). The "logged-in" profile is shared by every chat on the host: what you set stays set.',
    'state',
    {
      tabId: tabIdArg,
      action: z.enum(['get', 'set', 'save', 'load', 'clear']),
      domain: z.string().min(1).optional(),
      path: z.string().min(1).optional().describe('save/load: an absolute path on this host.'),
      cookies: z
        .union([z.array(z.record(z.unknown())), z.boolean()])
        .optional()
        .describe(
          'set: cookie objects (name, value, and domain+path or url); clear: true to clear cookies.',
        ),
      origins: z
        .array(
          z.object({
            origin: z.string().min(1),
            localStorage: z.array(z.object({ name: z.string(), value: z.string() })),
          }),
        )
        .optional(),
      localStorage: z
        .union([z.record(z.string()), z.boolean()])
        .optional()
        .describe('set: {key:value} for the current origin; clear: true to clear it.'),
    },
  );
  browserTool(
    'patch_browser_eval',
    'Run JavaScript in the page (or in the iframe whose address contains `frameUrl`) and return its JSON value: an expression ("document.title") or a function ("() => localStorage.length"); promises are awaited. Cut at 100000 characters. For debugging and for reading what the page holds that patch_browser_read does not.',
    'eval',
    {
      tabId: tabIdArg,
      expression: z.string().min(1),
      frameUrl: z.string().min(1).optional(),
    },
  );
  browserTool(
    'patch_browser_console',
    "The tab's console messages and uncaught page errors since it opened (last 500): { type, text, url }. `level` filters (log, warning, error, pageerror …), `limit` the newest N (default 100), `clear` empties the buffer.",
    'console',
    {
      tabId: tabIdArg,
      level: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      clear: z.boolean().optional(),
    },
  );
  browserTool(
    'patch_browser_network',
    "The tab's network requests (last 500): { id, method, url, resourceType, status, mimeType, ms, failure }. `urlContains` filters, `limit` the newest N (default 100), `clear` empties the buffer. Pass `bodyOf` (an id from the list) to get that response's body instead (text up to 100000 chars; binary is only sized).",
    'network',
    {
      tabId: tabIdArg,
      urlContains: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      clear: z.boolean().optional(),
      bodyOf: z.number().int().min(1).optional(),
    },
  );
  browserTool(
    'patch_browser_viewport',
    'Resize the tab (`width`, `height`), emulate a named device (`device`, e.g. "Pixel 7", "iPhone 14": viewport, pixel ratio, touch and the matching mobile user agent) or put it back (`reset`). Returns the resulting size, user agent and pixel ratio. The user agent is changed ONLY when you ask for a device.',
    'viewport',
    {
      tabId: tabIdArg,
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      device: z.string().min(1).optional(),
      reset: z.boolean().optional(),
    },
  );

  // ---- patch_browser_tabs -----------------------------------------------------
  server.registerTool(
    'patch_browser_tabs',
    {
      description:
        'List every open browser tab on this host — tabId, title, url, profile, and `openerTabId` for a tab a link opened — across every chat. A tab that crashed, or whose browser closed, is reopened for you the next time you use it.',
      inputSchema: {},
    },
    async () => {
      const res = await uds<unknown>({ method: 'GET', path: '/internal/browser/tabs' });
      return toolResult(res);
    },
  );

  // ---- patch_browser_close ----------------------------------------------------
  server.registerTool(
    'patch_browser_close',
    {
      description:
        'Close a browser tab opened with patch_browser_open. A "logged-out" tab\'s throwaway cookies go with it.',
      inputSchema: { tabId: z.string().min(1).describe(TAB_ID_PARAM) },
    },
    async ({ tabId }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/browser/close',
        body: { tabId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_history ------------------------------------------------------
  server.registerTool(
    'patch_history',
    {
      description:
        "Paginated read of another chat's record, from the Patch server — for a chat on ANY host, including one whose host is offline. Returns { events, nextFromSeq? }: entries with seq >= fromSeq (default 0), oldest first; pass nextFromSeq as fromSeq for the next page. limit defaults to 50; values above the 200 hard cap are clamped to 200 (not rejected). Use after patch_peek when you need older entries. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
      inputSchema: {
        chatId: z.string().min(1).describe(CHAT_ID_PARAM),
        fromSeq: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe(
            'Event sequence number to start reading from; omit to start at the beginning of the retained history.',
          ),
        limit: z.number().int().positive().optional(),
      },
    },
    async ({ chatId, fromSeq, limit }) => {
      const params = new URLSearchParams();
      if (fromSeq !== undefined) params.set('fromSeq', String(fromSeq));
      if (limit !== undefined) params.set('limit', String(limit));
      // Correlates a cross-host relay to this chat (spec/03 § Cross-chat tools).
      params.set('callerChatId', callerChatId);
      const qs = params.toString();
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/history/${encodeURIComponent(chatId)}${qs ? `?${qs}` : ''}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_list_chats ---------------------------------------------------
  server.registerTool(
    'patch_list_chats',
    {
      description:
        "List all chats the user has, ACROSS every host on the account, identically whichever host a chat lives on. Each entry has chatId, hostId, name, folder, status (lifecycle), chatStatus (what the chat is doing: idle, running, waiting_for_user, failed, …), pinned, lastUpdated and a one-line preview/statusSummary. Read a chat with patch_peek/patch_history; find one by content with patch_search_chats. An archived chat has status 'archived'; hidden and snoozed chats say so in hidden and snoozed. Default lists current chats only (not archived, hidden or snoozed): pass scope='all' to list every chat that is not deleted (do this before telling the user a chat does not exist), or scope='archived' for archived only. A message to an archived chat brings it back. Sorted: pinned first, then most-recent. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
      inputSchema: { scope: z.enum(['archived', 'all']).optional() },
    },
    async ({ scope }) => {
      const params = new URLSearchParams();
      params.set('callerChatId', callerChatId);
      if (scope !== undefined) params.set('scope', scope);
      const qs = params.toString();
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/chats${qs ? `?${qs}` : ''}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_list_open_chats ----------------------------------------------
  server.registerTool(
    'patch_list_open_chats',
    {
      description:
        'List EVERY open chat on the account, across every host: not archived and not deleted; hidden and snoozed chats are included and say so in hidden and snoozed; most hidden chats are job chats, so filter with hidden and jobs (both optional, true or false) to see only the chats a person works in. Active chats first, then snoozed, then hidden, newest activity first within each, paged: returns { total, offset, chats, nextOffset? } and nextOffset is absent on the last page; pass it as offset to continue. Each chat has chatId, hostId, name, folder, status, chatStatus, state (active, snoozed or hidden: say it when you name the chat), hidden, snoozed, lastUpdated and a one-line preview/statusSummary. Use this, not a guess, before telling the user an open chat does not exist; patch_list_chats with an empty-handed default shows current chats only. Every time in the answer also comes as a <name>Spoken field with the clock time and how long ago: quote those, never work a time out from the epoch number.',
      inputSchema: {
        offset: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Where the page starts, default 0.'),
        limit: z
          .number()
          .int()
          .positive()
          .max(200)
          .optional()
          .describe('Chats per page, default 40.'),
        hidden: z
          .boolean()
          .optional()
          .describe(
            'true: only hidden chats; false: only chats that are not hidden; omitted: both.',
          ),
        jobs: z
          .boolean()
          .optional()
          .describe(
            'true: only chats a job started; false: only chats a person started; omitted: both.',
          ),
      },
    },
    async ({ offset, limit, hidden, jobs }) => {
      const params = new URLSearchParams();
      params.set('callerChatId', callerChatId);
      params.set('scope', 'open');
      if (hidden !== undefined) params.set('hidden', String(hidden));
      if (jobs !== undefined) params.set('jobs', String(jobs));
      if (offset !== undefined) params.set('offset', String(offset));
      if (limit !== undefined) params.set('limit', String(limit));
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/chats?${params.toString()}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_search_chats --------------------------------------------------
  server.registerTool(
    'patch_search_chats',
    {
      description:
        'Search every chat on the account through the Patch server. Case-insensitive substring match on chat name, folder, status summary and message text. Returns { results, truncated, chatsWithoutLog }: results are best first (name matches outrank body matches, then most recent), each with chatId, name, folder, status, matchedIn and up to three message excerpts (seq, role, text). Every chat that is not deleted is searched, hidden, snoozed and archived included; each result says status, hidden and snoozed. chatsWithoutLog counts chats the server holds no message log for — those were matched on metadata only, so a miss is not proof a chat never said it. Follow up with patch_history for the full chat. Read-only. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host time zone: quote those, never work a time out from the epoch number.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Text to find in chat names, folders, summaries and messages.'),
        limit: z.number().int().positive().max(100).optional().describe('Max chats, default 20.'),
      },
    },
    async ({ query, limit }) => {
      const params = new URLSearchParams();
      params.set('callerChatId', callerChatId);
      params.set('query', query);
      if (limit !== undefined) params.set('limit', String(limit));
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/search-chats?${params.toString()}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_activity ------------------------------------------------------
  server.registerTool(
    'patch_activity',
    {
      description:
        "Read the USER'S OWN messages for a window — not agent output, which is already reachable via patch_peek/patch_history. Returns { messages, messagesTruncated, nextMessagesCursor? }. messages are role='user' turns, oldest first, across every host (chatId, chatName, hostId, folder, text, ts — ms-epoch, kind?). `kind` is absent when a person actually typed the message (composer, voice, a fork/side message); otherwise it names what the host fired on its own behalf instead: 'job' (a job's fire into an existing chat), 'hook' (an agent-response hook's resubmit), 'goal' (a goal evaluator's not-met resubmit), or 'machine' (a self-wake, a finished-chats delivery to the Manager, a patch_delegate relay, a `patch chats send-to` from the CLI, or the todo list advancing). Filter on `kind` being absent to see only what a person wrote. Read from the server's record, so chats on offline hosts are included. `since`/`until` are ms-epoch and the window is capped server-side (30 days) regardless of what you ask for. If `messagesTruncated` is true, re-call with `nextMessagesCursor` as `messagesCursor` (same since/until) to continue. Pass includeSessions:true to ALSO get the user's chat dwell time: `chatSessions` (chatId, chatName, hostId, folder, start, end, durationMs — ms-epoch) are periods a chat was open on a FOCUSED, VISIBLE surface, with `sessionsTruncated` and `nextSessionsCursor?`; page it with `sessionsCursor` (independent of messagesCursor — a list that was not truncated is re-read from `since`). Without includeSessions the result has no session fields. Read-only.",
      inputSchema: {
        since: z.number().int().nonnegative(),
        until: z.number().int().nonnegative(),
        messagesCursor: z.number().int().nonnegative().optional(),
        includeSessions: z.boolean().optional(),
        sessionsCursor: z.number().int().nonnegative().optional(),
        limit: z
          .number()
          .int()
          .positive()
          .max(500)
          .optional()
          .describe('Max rows per list per page, up to 500; page on with messagesCursor.'),
      },
    },
    async ({ since, until, messagesCursor, includeSessions, sessionsCursor, limit }) => {
      const params = new URLSearchParams();
      params.set('callerChatId', callerChatId);
      params.set('since', String(since));
      params.set('until', String(until));
      if (messagesCursor !== undefined) params.set('messagesCursor', String(messagesCursor));
      if (includeSessions !== undefined) params.set('includeSessions', String(includeSessions));
      if (sessionsCursor !== undefined) params.set('sessionsCursor', String(sessionsCursor));
      if (limit !== undefined) params.set('limit', String(limit));
      const res = await uds<unknown>({
        method: 'GET',
        path: `/internal/activity?${params.toString()}`,
      });
      return toolResult(res);
    },
  );

  // ---- patch_stop ---------------------------------------------------------
  server.registerTool(
    'patch_stop',
    {
      description:
        'Stop a running chat (aborts the in-flight SDK query). Idempotent: already-idle chats no-op.',
      inputSchema: { chatId: z.string().min(1).describe(CHAT_ID_PARAM) },
    },
    async ({ chatId }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: `/internal/stop/${encodeURIComponent(chatId)}`,
        body: { callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_notify -------------------------------------------------------
  server.registerTool(
    'patch_notify',
    {
      description:
        "Tell the user something they did not ask for right now — a build finished, a watched condition tripped, they are still up at 1am. NOT for replying to a turn they just sent. You choose two things and only two: what to say, and how much it matters. Where it lands is not yours to pick — Patch sends it to every computer, and to the phone as well when they are away from their computer, because only Patch knows where they are. importance: 'silent' makes no sound and asks for nothing now, it is simply there next time they look (a daily summary, a watcher's line); 'normal' is an ordinary notification, skipped on a device that is already showing this chat; 'urgent' goes to every device with a more urgent sound and is never skipped — use it when you can say what is lost by waiting an hour. Tapping it opens this chat, unless deepLink names somewhere better to land (an installed app's custom-scheme or https URI, e.g. the task the notification is about). Your message must NAME where that link goes — say the app or the thing, e.g. 'open it in Citymapper' — because a link the message does not mention is refused and the tap opens this chat instead. quickReplies is at most 2 short strings (e.g. 'Yes', 'Snooze 10 min'); each renders as its own button on the notification that, tapped, sends that exact text back into this chat as the user's reply — use it when you can predict the answer, not as a substitute for asking a real question. spoken (urgent only, max 200 characters) is a short line Patch reads aloud automatically on the user's device when the alert arrives, so they hear it without looking — write it as one plain sentence meant to be heard (no links or formatting), and do not assume they will also read the notification text. If the chat is snoozed the user is not watching its output, but this is still delivered, and the result says {snoozed:true} — so alert them with this for anything they need to see.",
      inputSchema: {
        message: z.string().min(1),
        importance: z.enum(['silent', 'normal', 'urgent']),
        deepLink: z.string().min(1).optional(),
        quickReplies: z.array(z.string().min(1).max(40)).max(2).optional(),
        spoken: z.string().min(1).max(200).optional(),
      },
    },
    async ({ message, importance, deepLink, quickReplies, spoken }) => {
      const body: Record<string, unknown> = { message, priority: importance, callerChatId };
      if (deepLink !== undefined) body['deepLink'] = deepLink;
      if (quickReplies !== undefined) body['quickReplies'] = quickReplies;
      if (spoken !== undefined) body['spoken'] = spoken;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/notify', body });
      return toolResult(res);
    },
  );

  // ---- patch_phone --------------------------------------------------------
  server.registerTool(
    'patch_phone',
    {
      description:
        "EXPERIMENTAL. Control the user's linked Android phone from this chat. command.kind 'media' with action play|pause|toggle|next|previous|stop drives whatever music or podcast app is playing; 'podcast' with a url opens that podcast or episode link in the app on the phone that handles it; 'install' with apkUrl and label downloads an APK and opens Android's installer (the user still taps Install). Needs Settings → Experimental features on and the Patch app connected on the phone. Delivery is not confirmed: if the phone is not connected the user is told in their notifications, not you.",
      inputSchema: { command: PhoneCommand },
    },
    async ({ command }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/phone',
        body: { callerChatId, command },
      });
      return toolResult(res);
    },
  );

  // ---- patch_speak --------------------------------------------------------
  server.registerTool(
    'patch_speak',
    {
      description:
        "Say something OUT LOUD on a voice device in the house. A different act from notifying: it fills the room, anyone there hears it, and it is gone — no notification is left behind for later. Use it when the user is in the house and away from screens, and the thing is worth saying to the room. deviceId picks a speaker ('kitchen', 'bedroom'); omit it and Patch picks the one most recently used, or all of them if none was. If no speaker is reachable it falls through to a push.",
      inputSchema: {
        message: z.string().min(1),
        deviceId: z.string().min(1).optional(),
      },
    },
    async ({ message, deviceId }) => {
      const body: Record<string, unknown> = { channel: 'speakers', message, callerChatId };
      if (deviceId !== undefined) body['deviceId'] = deviceId;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/notify', body });
      return toolResult(res);
    },
  );

  // ---- patch_ask_human ----------------------------------------------------
  server.registerTool(
    'patch_ask_human',
    {
      description:
        "Say you are BLOCKED until the user does something themselves, in the world: grant a permission the OS will only take by hand, plug something in, sign a form, take a photo. Not for a decision (ask a question) and not for approving a tool (that already prompts) — this is for work only they can do. It pushes to their phone, pulls this chat out of Hidden (or Archived), and leaves the task ON the chat's row until they act on it — so a hidden job cannot sit blocked where nobody is looking, and a missed notification does not lose the request. Say the task as an instruction they could follow without reading the chat ('grant Screen Recording to Foreman Observer in System Settings'), and put the consequence in `why` ('until then I am judging your day from window titles alone'). If this chat has a goal, the goal is held (not judged impossible) until they reply, or until `until` passes. Having called it, decide for yourself whether to wait or carry on with what is still possible. If the result says snoozed:true the chat is snoozed: the user is not watching it, and was still pushed. When you can see the action has happened (the user did it, or you checked), call it again with done:true and no task to clear the request: the chat's row stops waiting and, if it is snoozed, it drops back into its snooze.",
      inputSchema: {
        task: z.string().min(1).optional(),
        items: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('The separate things the user must do, one line each.'),
        done: z.boolean().optional(),
        why: z.string().min(1).optional(),
        until: z
          .string()
          .optional()
          .describe('ISO time the blocker clears by itself; an armed goal resumes then.'),
      },
    },
    async ({ task, items, why, until, done }) => {
      if (done === true) {
        if (task !== undefined || items !== undefined || why !== undefined || until !== undefined) {
          throw new Error('patch_ask_human: done:true takes no task, items, why or until');
        }
        const res = await uds<unknown>({
          method: 'POST',
          path: '/internal/ask_human_done',
          body: { callerChatId },
        });
        return toolResult(res);
      }
      if (task === undefined) throw new Error('patch_ask_human: task is required');
      const body: Record<string, unknown> = { task, callerChatId };
      if (why !== undefined) body['why'] = why;
      if (items !== undefined) body['items'] = items;
      if (until !== undefined) {
        const at = Date.parse(until);
        if (Number.isNaN(at)) throw new Error('patch_ask_human: until must be an ISO time');
        body['resumeAt'] = at;
      }
      const res = await uds<unknown>({ method: 'POST', path: '/internal/ask_human', body });
      return toolResult(res);
    },
  );

  // ---- patch_surface -------------------------------------------------------
  server.registerTool(
    'patch_surface',
    {
      description:
        "Bring this chat back into the user's view and tell them, when nothing is blocked and nothing is asked. It takes the chat out of Hidden/Archived, puts one line on its row in the sidebar, and sends a notification — you do NOT need patch_notify as well. Hold a high bar: the user may have twenty jobs finish overnight and wants the one or two that actually matter. A job that did what it always does and found nothing unusual should say NOTHING and stay hidden. Write the summary as the finding itself ('the backup has been failing silently since Tuesday'), not as a description of the run ('backup check complete').",
      inputSchema: {
        summary: z.string().min(1).max(200),
      },
    },
    async ({ summary }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/surface',
        body: { summary, callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_artifact -----------------------------------------------------
  server.registerTool(
    'patch_artifact',
    {
      description:
        "Publish an HTML file from this chat's folder as a page the user can open — Patch's own Artifact tool. Use it whenever the answer is better as a page than as chat text (a report, a dashboard, a table, a rendered result): write the .html file, then publish it. Returns { artifactId, url, title }; the page appears as a card in the chat and opens in Patch's side panel. Republishing the SAME path replaces that page at the same URL, so iterate on one file instead of making new ones. path is relative to the chat folder; HTML only; 2 MB max.",
      inputSchema: {
        path: z.string().min(1),
        title: z.string().min(1).optional(),
      },
    },
    async ({ path, title }) => {
      const body: Record<string, unknown> = { path, callerChatId };
      if (title !== undefined) body['title'] = title;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/artifact', body });
      return toolResult(res);
    },
  );

  // ---- patch_artifact_list / patch_artifact_archive -------------------------
  server.registerTool(
    'patch_artifact_list',
    {
      description:
        'List the artifacts this chat has published, newest first, as { artifactId, title, path, updatedAt }. Archived ones are hidden unless archived is true (then ONLY the archived ones are listed). Use it to find stale pages before clearing them with patch_artifact_archive.',
      inputSchema: { archived: z.boolean().optional() },
    },
    async ({ archived }) => {
      const body: Record<string, unknown> = { callerChatId };
      if (archived !== undefined) body['archived'] = archived;
      return toolResult(
        await uds<unknown>({ method: 'POST', path: '/internal/artifact-list', body }),
      );
    },
  );

  server.registerTool(
    'patch_artifact_archive',
    {
      description:
        "Clear stale artifacts out of this chat's Artifacts list. Pass the artifactIds (from patch_artifact_list or an earlier patch_artifact result). Archiving only hides them from the list — nothing is deleted, cards already in the transcript still open, and republishing the same path brings the page back. restore: true undoes an archive. An unknown id fails the whole call.",
      inputSchema: {
        artifactIds: z.array(z.string().min(1)).min(1).max(1000),
        restore: z.boolean().optional(),
      },
    },
    async ({ artifactIds, restore }) => {
      const body: Record<string, unknown> = { artifactIds, callerChatId };
      if (restore !== undefined) body['restore'] = restore;
      return toolResult(
        await uds<unknown>({ method: 'POST', path: '/internal/artifact-archive', body }),
      );
    },
  );

  // ---- patch_pad_* ---------------------------------------------------------
  const padCall = async (body: Record<string, unknown>): Promise<ReturnType<typeof toolResult>> =>
    toolResult(
      await uds<unknown>({
        method: 'POST',
        path: '/internal/pad',
        body: { ...body, callerChatId },
      }),
    );

  server.registerTool(
    'patch_pad_create',
    {
      description:
        'Start a Pad: a design space the user opens beside this chat and edits directly (select, move, resize, retype, delete, note, draw). Use it whenever you would otherwise describe a design in words, send a screenshot or ask "what do you think of this layout" — the user reacts to the real thing. WORKFLOW: (1) Put the screens in a folder in this chat\'s folder, ideally inside the project (e.g. projects/<app>/design/<name>/), not a temp dir: one .html file per screen (index.html first), or a pad.json `{ "screens": [{ "id", "name", "path" }] }` (path may carry a #fragment); assets load relative to the folder. Screens fill the viewport and are responsive; no fake device frames or title banners. (2) For a change to an existing screen, start from the app\'s REAL markup and styles, not a from-scratch mockup. (3) Check each screen renders (desktop and phone width) before creating. (4) Call this tool; the Pad appears as a card in this chat — there is no link to hand over. (5) The user\'s changes stay pending in the Pad until they are sent; when the user says they have made changes, or patch_pad_list shows some pending, call patch_pad_collect(padId) yourself rather than asking them to press Send. Either way they arrive as a [Pad] message with a picture of each: open every picture before acting, make each change real in the source in the code\'s own idiom, then call patch_pad_update(padId, dir) to publish the revision and patch_pad_reply(padId, text) to close the batch. Fails with "no index.html or pad.json in <dir>" if the folder has neither. `app` files the Pad under that app\'s name (e.g. "Patch"); `device` is how it opens (default desktop). Returns { id, name, screens }, plus `warnings` when a Pad filed under Patch carries no real-app reference (real.css captured from the real app, or a reference/ screenshot); the Pad appears as a card in this chat.',
      inputSchema: {
        dir: z.string().min(1),
        name: z.string().min(1),
        app: z.string().min(1).optional(),
        device: z.enum(['desktop', 'phone']).optional(),
      },
    },
    async ({ dir, name, app, device }) =>
      padCall({ op: 'create', dir, name, ...(app ? { app } : {}), ...(device ? { device } : {}) }),
  );

  server.registerTool(
    'patch_pad_update',
    {
      description:
        "Replace the contents of a Pad this chat created with the current files in `dir` — new and changed screens, new assets, removed screens. The user's pending changes stay; an open editor reloads itself. Use it after acting on a [Pad] message (before patch_pad_reply), or to add a screen. Needs a Pad from patch_pad_create; the folder needs index.html or pad.json. Returns { id, name, screens, addedScreens }; the Pad's card in this chat is refreshed.",
      inputSchema: {
        padId: z.string().min(1).describe('The Pad id returned by patch_pad_create.'),
        dir: z.string().min(1),
      },
    },
    async ({ padId, dir }) => padCall({ op: 'update', padId, dir }),
  );

  server.registerTool(
    'patch_pad_reply',
    {
      description:
        'Answer the batch of changes the user sent from a Pad: closes the oldest open batch, marks its changes done and shows your reply under it. Call it once you have acted on a [Pad] message, after patch_pad_update; it fails with "no open batch for this pad" when no [Pad] message is waiting. `text` is one or two lines on what you did.',
      inputSchema: {
        padId: z.string().min(1).describe('The Pad id named in the [Pad] message.'),
        text: z.string().min(1),
      },
    },
    async ({ padId, text }) => padCall({ op: 'reply', padId, text }),
  );

  server.registerTool(
    'patch_meeting_notes',
    {
      description:
        'Change the notes of the meeting running in this chat, when the user asks you to. op "add_point" adds a point (title is "<Speaker>: the main thrust", optional bullets, decided); op "edit_point" rewrites a point by topicId (the id in the meeting context); op "add_research" appends researched bullets to a point, with source {name,url}; op "set_summary" rewrites the summary. Any figure must carry the source you read it from: without one the call is refused. The user sees a chip on your reply saying what changed, so say it in a line too. Fails when this chat has no meeting or the point does not exist.',
      inputSchema: {
        op: z.enum(['add_point', 'edit_point', 'add_research', 'set_summary']),
        title: z.string().min(1).optional(),
        topicId: z.string().min(1).optional(),
        bullets: z.array(z.string().min(1)).max(3).optional(),
        decided: z.boolean().optional(),
        headline: z.string().min(1).optional().describe('Replacement summary for set_summary.'),
        source: z.object({ name: z.string().min(1), url: z.string().url() }).optional(),
      },
    },
    async (args) =>
      toolResult(
        await uds({
          method: 'POST',
          path: '/internal/meeting-notes',
          body: { callerChatId, edit: definedOnly(args) },
        }),
      ),
  );

  server.registerTool(
    'patch_capture_screen',
    {
      description:
        'Read the screen of the REAL Patch app that the user captured with "Capture this screen" (web: ⌘⇧K), so you can see what they see instead of guessing. Writes the newest capture into this chat folder under captures/<id>/ — page.html (web: the real screen as one self-contained file — real markup, styles and fonts inlined; open it with Playwright to see it, or start a Pad from it) and/or screen.png (open with Read) — and returns { id, surface, route, viewport, takenAt, dir, files }. Build any Patch design from the captured page, not a lookalike. `surface` picks web or phone; default is the newest of either. Fails with a clear message when nothing has been captured: ask the user to run the capture action and call again.',
      inputSchema: {
        surface: z.enum(['web', 'phone']).optional(),
      },
    },
    async ({ surface }) => padCall({ op: 'capture', ...(surface ? { surface } : {}) }),
  );

  server.registerTool(
    'patch_pad_list',
    {
      description:
        'List the Pads this chat owns, with their screens, pending change counts and whether a batch is waiting on you. Pending changes are ones the user made and has not sent: collect them with patch_pad_collect instead of asking the user to press Send.',
      inputSchema: {},
    },
    async () => padCall({ op: 'list' }),
  );

  server.registerTool(
    'patch_pad_collect',
    {
      description:
        "Collect the user's pending changes on a Pad this chat owns — the same as them pressing Send in the Pad. Draws a picture of each change and delivers them to this chat as the usual [Pad] message, which arrives as your next message; act on it, then patch_pad_update and patch_pad_reply as usual. With nothing pending it sends nothing and returns collected: 0. If an earlier batch is still waiting on a reply it stays open and the new one queues behind it — patch_pad_reply answers the oldest first, so reply once per batch. Returns the Pad with { collected, batchId?, message }.",
      inputSchema: {
        padId: z
          .string()
          .min(1)
          .describe('The Pad id returned by patch_pad_create or patch_pad_list.'),
      },
    },
    async ({ padId }) => padCall({ op: 'collect', padId }),
  );

  // ---- view_file ----------------------------------------------------------
  server.registerTool(
    'view_file',
    {
      description:
        "Show a file to the USER, inline in the chat. The opposite of Read: Read pulls a file into YOUR context to work on; view_file puts it on the user's screen and returns only a short ack, so the contents never enter your context. Use it whenever you want them to LOOK at something — a screenshot or diagram you made or found, a chart, a rendered HTML page, a PDF, or a document you made for them. Images (.png .jpg .jpeg .gif .webp .svg) render as a picture; .mp4 and .webm videos play inline with controls; .pdf renders in a viewer; audio (.mp3 .wav .m4a .ogg .opus .flac .aac) plays in an inline player; .html renders as a live page; Word/Excel/PowerPoint/OpenDocument, .rtf .epub .csv .tsv .txt .md .json and .zip show as a download card (name, size, download link) — use that to hand over a file you produced instead of telling them a path. Images, PDFs and audio 7 MB max, videos and files 50 MB max, pages 2 MB max. file_path may be absolute or relative to the chat folder, but must resolve inside it (or inside the chat's own config dir). Returns { kind, url, name } — having shown it, do not also Read it back to describe it unless asked; they can see it.",
      inputSchema: {
        file_path: z.string().min(1),
      },
    },
    async ({ file_path }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/view_file',
        body: { file_path, callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- link_file ----------------------------------------------------------
  server.registerTool(
    'link_file',
    {
      description:
        "Point the USER at a file or folder that already sits on this host's disk, anywhere on it, without uploading or reading it. In the chat it shows as a card with the file's name and path, and in the desktop app (when the app is running on this same machine) buttons to open the file or reveal it in Finder / the file manager. Use it when the user needs to go and find or work on a file in place — a project folder, a download, a document you edited — rather than view it inline (that is view_file, which only reaches files inside the chat folder and copies them to the screen). file_path must be absolute or start with ~/. Returns { name, absPath, isDirectory, size? }.",
      inputSchema: {
        file_path: z.string().min(1),
      },
    },
    async ({ file_path }) => {
      const res = await uds<unknown>({
        method: 'POST',
        path: '/internal/link_file',
        body: { file_path, callerChatId },
      });
      return toolResult(res);
    },
  );

  // ---- patch_call ---------------------------------------------------------
  server.registerTool(
    'patch_call',
    {
      description:
        'Ring the user phone-style (concurrent push + desktop ring; first surface to accept wins). On accept, drops the user into a sustained voice call against the calling chat, which opens with your message as the reason you called. On decline / 30s timeout / all surfaces missed, falls back to a push notification carrying the reason text. When the user has turned agent calls off, nothing rings and the result says so (rang: false). Use sparingly — a call demands attention. Pass chatId to ring on behalf of another chat; otherwise rings for the calling chat.',
      inputSchema: {
        chatId: z.string().min(1).optional(),
        message: z.string().min(1).optional(),
      },
    },
    async ({ chatId, message }) => {
      const body: Record<string, unknown> = { callerChatId };
      if (chatId !== undefined) body['chatId'] = chatId;
      if (message !== undefined) body['message'] = message;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/call', body });
      return toolResult(res);
    },
  );

  // ---- patch_end_call -----------------------------------------------------
  server.registerTool(
    'patch_end_call',
    {
      description:
        'Hang up the open voice call on this chat once the conversation is finished. Pass message to say a short goodbye first. Returns ended:false when no call is open. Never end a call while the user is still mid-thought or has asked for something you have not done.',
      inputSchema: {
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to end; defaults to this chat.'),
        message: z.string().min(1).optional(),
      },
    },
    async ({ chatId, message }) => {
      const body: Record<string, unknown> = { callerChatId };
      if (chatId !== undefined) body['chatId'] = chatId;
      if (message !== undefined) body['message'] = message;
      const res = await uds<unknown>({ method: 'POST', path: '/internal/end_call', body });
      return toolResult(res);
    },
  );

  enableIfTabsOpen();
  return server;
}

/** A non-2xx answer from the host; carries the status so retry can tell kinds apart. */
export class HostHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`patch-tools-server: host HTTP ${status}: ${body}`);
    this.name = 'HostHttpError';
  }
}

/** Socket errors that mean the host was not reached or is restarting. */
const TRANSIENT_SOCKET_CODES = new Set(['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'EPIPE']);

export interface RetryPolicy {
  /** Retries for transient errors (network, 5xx). */
  maxRetries: number;
  /** Longest total wait for the host link to come back. */
  linkOfflineBudgetMs: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_RETRY: RetryPolicy = {
  maxRetries: 3,
  linkOfflineBudgetMs: 10 * 60_000,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

type RetryKind = 'link_offline' | 'transient' | 'none';

function classifyError(err: unknown): RetryKind {
  if (err instanceof HostHttpError) {
    if (err.status === 503) {
      try {
        if ((JSON.parse(err.body) as { error?: unknown }).error === 'link_offline') {
          return 'link_offline';
        }
      } catch {
        // not JSON: an ordinary 503
      }
      return 'transient';
    }
    // 504 is the host's own timeout on a call that may have run; retrying could repeat it.
    if (err.status >= 500 && err.status !== 504) return 'transient';
    return 'none';
  }
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code !== undefined && TRANSIENT_SOCKET_CODES.has(code) ? 'transient' : 'none';
}

/**
 * Link offline: wait for it to return (up to a budget), then retry. Transient
 * network / 5xx: up to `maxRetries` retries with backoff. 4xx and anything
 * else: fail at once. The final error is the real one, never swallowed.
 */
export async function withRetry<T>(
  call: () => Promise<T>,
  policy: Partial<RetryPolicy> = {},
): Promise<T> {
  const p = { ...DEFAULT_RETRY, ...policy };
  let transientRetries = 0;
  let offlineWaitedMs = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const kind = classifyError(err);
      const delay = Math.min(p.maxDelayMs, p.baseDelayMs * 2 ** attempt);
      if (kind === 'link_offline' && offlineWaitedMs + delay <= p.linkOfflineBudgetMs) {
        offlineWaitedMs += delay;
        await p.sleep(delay);
        continue;
      }
      if (kind === 'transient' && transientRetries < p.maxRetries) {
        transientRetries++;
        await p.sleep(delay);
        continue;
      }
      throw err;
    }
  }
}

/** Internal: HTTP request via UDS, JSON in / JSON out. NO FALLBACK on errors. */
export function udsRequest<T>(socketPath: string, opts: UdsRequestOptions): Promise<T> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.localKey !== undefined) headers['authorization'] = `Bearer ${opts.localKey}`;
    let bodyBuf: Buffer | undefined;
    if (opts.body !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(opts.body), 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(bodyBuf.length);
    }
    const req = httpRequest(
      // agent:false = a fresh connection per call. The shared keep-alive agent
      // would reuse a socket the host closed when it restarted (EPIPE).
      { socketPath, method: opts.method, path: opts.path, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new HostHttpError(res.statusCode ?? 0, text));
            return;
          }
          if (text.length === 0) {
            resolve(undefined as unknown as T);
            return;
          }
          try {
            resolve(JSON.parse(text) as T);
          } catch (err) {
            reject(new Error(`patch-tools-server: bad JSON from host: ${(err as Error).message}`));
          }
        });
      },
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export async function runPatchToolsServerStdio(): Promise<void> {
  const chatId = process.env['PATCH_CHAT_ID'];
  const hostSocketPath = process.env['PATCH_HOST_SOCKET'] ?? process.env['PATCH_DAEMON_SOCKET'];
  const localKey = process.env['PATCH_DAEMON_LOCAL_KEY'];
  // Where the host writes its current key. This process outlives a host
  // restart and the host mints a new key on every start, so the launch-time
  // env value goes stale; the file is re-read on each call.
  const localKeyFile = process.env['PATCH_DAEMON_LOCAL_KEY_FILE'];
  // Which branch this turn is running on (spec/04 § Branching). Unset for
  // every turn predating parallel branches — reads as the chat's active
  // branch, which has no send-back of its own to make (`patch_send_back`
  // refuses it, below), so this is optional, not NO-FALLBACK like the three
  // above.
  const branchId = process.env['PATCH_BRANCH_ID'];
  if (!chatId || chatId.length === 0) {
    throw new Error('patch-tools-server: PATCH_CHAT_ID env var missing (NO FALLBACK)');
  }
  if (!hostSocketPath || hostSocketPath.length === 0) {
    throw new Error('patch-tools-server: PATCH_HOST_SOCKET env var missing (NO FALLBACK)');
  }
  // The host always sets this for the children it starts. Missing it means
  // this process was not started by a host, and every call it makes would be
  // refused anyway — so it fails here, where the reason is legible.
  if (!localKey || localKey.length === 0) {
    throw new Error('patch-tools-server: PATCH_DAEMON_LOCAL_KEY env var missing (NO FALLBACK)');
  }
  const currentKey = (): string =>
    localKeyFile && localKeyFile.length > 0 ? readFileSync(localKeyFile, 'utf8').trim() : localKey;
  // The user's edits of tool descriptions come from the host as this process
  // starts, so a turn's child always begins from the current set.
  const toolPromptOverrides = parseToolPromptOverrides(
    await udsRequest<unknown>(hostSocketPath, {
      method: 'GET',
      path: '/internal/tool-prompts',
      localKey: currentKey(),
    }),
  );
  // A host with no browser component refuses this (503); that must not stop
  // every other tool from starting, so it is logged and read as "no tabs".
  let tabs: unknown[] = [];
  try {
    ({ tabs } = await udsRequest<{ tabs: unknown[] }>(hostSocketPath, {
      method: 'GET',
      path: '/internal/browser/tabs',
      localKey: currentKey(),
    }));
  } catch (err) {
    console.error(`patch-tools-server: could not list browser tabs: ${(err as Error).message}`);
  }
  const server = buildPatchToolsServer({
    hostSocketPath,
    chatId,
    toolPromptOverrides,
    browserTabsOpen: tabs.length > 0,
    omitTools: parseOmitToolsArg(process.argv.slice(2)),
    localKey:
      localKeyFile && localKeyFile.length > 0
        ? () => {
            const key = readFileSync(localKeyFile, 'utf8').trim();
            if (key.length === 0) {
              throw new Error(`patch-tools-server: ${localKeyFile} is empty (NO FALLBACK)`);
            }
            return key;
          }
        : localKey,
    ...(branchId && branchId.length > 0 ? { branchId } : {}),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
