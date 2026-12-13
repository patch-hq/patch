// Tool catalog — mirrors packages/web/src/lib/toolsCatalog.ts (deliberately
// duplicated rather than shared, same convention as chatStore/ws.ts between
// the two apps: mobile depends on @patch/wire, not on @patch/web).
//
// A curated, human-readable inventory of the tools an agent can reach for: the
// common native Claude Code tools plus Patch's own cross-chat MCP tools. Each
// entry carries the identifier the host uses to gate the tool (`name` — the
// SDK `disallowedTools` id), a friendly `label`, a plain-English `description`
// of WHAT IT DOES, and its `params` DEFINITION. The Tools sheet renders this
// list with a per-tool on/off switch; the OFF set rides `chat.input` and the
// host removes those tools from the model's context (spec/02 § Tools).
//
// This is presentation metadata, NOT the source of truth for which tools exist
// (that is the SDK + the `patch-tools` MCP server). An unknown tool the agent
// calls still renders via `describeTool`'s graceful fallback.

export type ToolCategory = 'native' | 'patch';

interface ToolCatalogEntry {
  /** Identifier the host gates on (SDK `disallowedTools`). Native tools use
   *  the bare name (`Bash`); Patch MCP tools use the `mcp__patch__…` id. */
  name: string;
  /** Friendly display name (the bare tool name, no MCP prefix). */
  label: string;
  /** Native Claude Code tool vs Patch's own cross-chat MCP tool. */
  category: ToolCategory;
  /** Plain-English "what it does" — exactly ONE sentence, present tense,
   *  starting with the verb, describing the TOOL and never the toggle. */
  description: string;
  /** The tool's parameter DEFINITION (a compact signature). */
  params: string;
}

// The Patch MCP server is registered under the name `patch`, so its tools are
// exposed to the model as `mcp__patch__<tool>` — the id the host gates on.
export const PATCH_MCP_PREFIX = 'mcp__patch__';

/** Fully-qualified disallow id for a Patch MCP tool (`patch_spawn` → id). */
export function patchToolId(tool: string): string {
  return `${PATCH_MCP_PREFIX}${tool}`;
}

const NATIVE_TOOLS: ToolCatalogEntry[] = [
  {
    name: 'Bash',
    label: 'Bash',
    category: 'native',
    description: 'Runs a shell command in the chat folder.',
    params: 'command: string, timeout?: number, run_in_background?: boolean',
  },
  {
    name: 'Read',
    label: 'Read',
    category: 'native',
    description:
      'Reads a file from disk (text, images, PDFs, notebooks) so the agent can see its contents.',
    params: 'file_path: string, offset?: number, limit?: number',
  },
  {
    name: 'Edit',
    label: 'Edit',
    category: 'native',
    description: 'Makes an exact string replacement inside an existing file.',
    params: 'file_path: string, old_string: string, new_string: string, replace_all?: boolean',
  },
  {
    name: 'Write',
    label: 'Write',
    category: 'native',
    description: 'Creates a new file or overwrites an existing one with new contents.',
    params: 'file_path: string, content: string',
  },
  {
    name: 'Glob',
    label: 'Glob',
    category: 'native',
    description: 'Finds files by name pattern (e.g. `src/**/*.ts`).',
    params: 'pattern: string, path?: string',
  },
  {
    name: 'Grep',
    label: 'Grep',
    category: 'native',
    description: 'Searches file contents with a regular expression across the project.',
    params: 'pattern: string, path?: string, glob?: string, output_mode?: string',
  },
  {
    name: 'WebSearch',
    label: 'WebSearch',
    category: 'native',
    description: 'Searches the web and returns results the agent can read.',
    params: 'query: string, allowed_domains?: string[]',
  },
  {
    name: 'WebFetch',
    label: 'WebFetch',
    category: 'native',
    description: 'Fetches a URL and extracts its content for the agent to read.',
    params: 'url: string, prompt: string',
  },
  {
    name: 'Monitor',
    label: 'Monitor',
    category: 'native',
    description:
      'Runs a script in the background and turns every line it prints into an event in this chat — a log tail, a file watch, a poll loop.',
    params: 'command: string, description: string, timeout_ms?: number, persistent?: boolean',
  },
  {
    name: 'TaskStop',
    label: 'TaskStop',
    category: 'native',
    description: 'Stops a running background task — the way a monitor is cancelled early.',
    params: 'task_id: string',
  },
];

const PATCH_TOOLS: ToolCatalogEntry[] = [
  {
    name: patchToolId('patch_agent'),
    label: 'patch_agent',
    category: 'patch',
    description:
      'Runs a scoped task in a Patch-owned child agent and returns its result directly to this chat.',
    params:
      'prompt: string, model?: string, folder?: string, disallowedTools?: string[], background?: boolean',
  },
  {
    name: patchToolId('patch_spawn'),
    label: 'patch_spawn',
    category: 'patch',
    description: 'Creates a brand-new persistent chat in a folder and returns its id.',
    params: 'folder: string, name?: string, prompt?: string',
  },
  {
    name: patchToolId('patch_send_to'),
    label: 'patch_send_to',
    category: 'patch',
    description:
      'Delivers a message into another existing chat as if the human sent it (agent-to-agent).',
    params: 'chatId: string, message: string, localId?: string',
  },
  {
    name: patchToolId('patch_send_back'),
    label: 'patch_send_back',
    category: 'patch',
    description:
      "Posts a side branch's conclusion back into its parent track as a quiet, summarised row.",
    params: '(no params)',
  },
  {
    name: patchToolId('patch_peek'),
    label: 'patch_peek',
    category: 'patch',
    description:
      "Reads another chat's status and latest entries from the server, on any host, without messaging it (read-only).",
    params: 'chatId: string, limit?: number',
  },
  {
    name: patchToolId('patch_notify'),
    label: 'patch_notify',
    category: 'patch',
    description: "Sends a push notification to the user's phone.",
    params: 'title: string, body: string',
  },
  {
    name: patchToolId('patch_artifact'),
    label: 'patch_artifact',
    category: 'patch',
    description:
      'Publishes an HTML file from the chat folder as a page you can open — the artifact appears as a card in the chat.',
    params: 'path: string, title?: string',
  },
  {
    name: patchToolId('patch_artifact_list'),
    label: 'patch_artifact_list',
    category: 'patch',
    description: 'Lists the artifacts this chat has published, so stale ones can be found.',
    params: 'archived?: boolean',
  },
  {
    name: patchToolId('patch_artifact_archive'),
    label: 'patch_artifact_archive',
    category: 'patch',
    description:
      "Clears stale artifacts out of the chat's Artifacts list; republishing a page brings it back.",
    params: 'artifactIds: string[], restore?: boolean',
  },
  {
    name: patchToolId('view_file'),
    label: 'view_file',
    category: 'patch',
    description:
      "Shows an image or HTML file inline in the chat without reading it into the agent's context.",
    params: 'file_path: string',
  },
  {
    name: patchToolId('link_file'),
    label: 'link_file',
    category: 'patch',
    description:
      'Points at a file or folder anywhere on the host disk, with buttons to open it or reveal it in the file manager.',
    params: 'file_path: string',
  },
  {
    name: patchToolId('patch_set_timer'),
    label: 'patch_set_timer',
    category: 'patch',
    description:
      "Starts a timer or sets an alarm that Patch keeps and rings on the user's devices.",
    params: 'seconds?: number, at?: string, label?: string',
  },
  {
    name: patchToolId('patch_update_timer'),
    label: 'patch_update_timer',
    category: 'patch',
    description: 'Pauses, resumes, retimes or renames a timer.',
    params:
      'timer?: string, paused?: boolean, addSeconds?: number, setSeconds?: number, label?: string',
  },
  {
    name: patchToolId('patch_cancel_timer'),
    label: 'patch_cancel_timer',
    category: 'patch',
    description: 'Cancels a timer or alarm, or stops one that is ringing.',
    params: 'timer?: string',
  },
  {
    name: patchToolId('patch_list_timers'),
    label: 'patch_list_timers',
    category: 'patch',
    description: 'Reads the timers and alarms that are set and how long each has left.',
    params: '(no params)',
  },
  {
    name: patchToolId('patch_list_screens'),
    label: 'patch_list_screens',
    category: 'patch',
    description: 'Reads the screens that are set up, whether each is online and what it shows.',
    params: '(no params)',
  },
  {
    name: patchToolId('patch_show_on_screen'),
    label: 'patch_show_on_screen',
    category: 'patch',
    description: 'Puts an HTML page on a screen, as a tab or filling the whole screen.',
    params: 'screen?: string, title: string, html: string, fullscreen?: boolean',
  },
  {
    name: patchToolId('patch_update_screen'),
    label: 'patch_update_screen',
    category: 'patch',
    description: 'Replaces, renames or reframes a page already on a screen.',
    params: 'screen?: string, page?: string, title?: string, html?: string, fullscreen?: boolean',
  },
  {
    name: patchToolId('patch_remove_from_screen'),
    label: 'patch_remove_from_screen',
    category: 'patch',
    description: 'Takes a page off a screen, back to the clock when none is left.',
    params: 'screen?: string, page?: string',
  },
  {
    name: patchToolId('patch_show_card'),
    label: 'patch_show_card',
    category: 'patch',
    description:
      'Leaves a small glance card on idle screens and in the app, until dismissed or expired.',
    params: 'text: string, detail?: string, until?: string, screens?: string[]',
  },
  {
    name: patchToolId('patch_list_cards'),
    label: 'patch_list_cards',
    category: 'patch',
    description: 'Reads the glance cards showing now.',
    params: '(no params)',
  },
  {
    name: patchToolId('patch_dismiss_card'),
    label: 'patch_dismiss_card',
    category: 'patch',
    description: 'Takes a glance card down everywhere.',
    params: 'card?: string',
  },
  {
    name: patchToolId('patch_tv_status'),
    label: 'patch_tv_status',
    category: 'patch',
    description: 'Reads what is on the TV: the app, playing or paused, and the title when known.',
    params: 'tv?: string',
  },
  {
    name: patchToolId('patch_tv_open'),
    label: 'patch_tv_open',
    category: 'patch',
    description:
      'Opens an app on the TV by name, or a link, unless it is bedtime and the PIN has not been entered.',
    params: 'tv?: string, target: string',
  },
  {
    name: patchToolId('patch_tv_control'),
    label: 'patch_tv_control',
    category: 'patch',
    description: 'Plays, pauses, seeks, sets the volume, puts the TV on standby or wakes it.',
    params:
      "tv?: string, command: 'play' | 'pause' | 'seek' | 'volume' | 'standby' | 'wake', value?: number",
  },
  {
    name: patchToolId('patch_tv_show'),
    label: 'patch_tv_show',
    category: 'patch',
    description: 'Puts a note or an HTML page on the TV screen.',
    params: 'tv?: string, title?: string, note?: string, html?: string, fullscreen?: boolean',
  },
  {
    name: patchToolId('patch_tv_limits'),
    label: 'patch_tv_limits',
    category: 'patch',
    description: "Reads the TV's bedtime, or changes when it starts and ends.",
    params: 'bedtimeStart?: string, bedtimeEnd?: string',
  },
  {
    name: patchToolId('patch_wake_me'),
    label: 'patch_wake_me',
    category: 'patch',
    description:
      'Schedules the agent to be woken later with a message — the durable, self-wake timer.',
    params: 'message: string, in?: string, at?: string, notAfter?: string',
  },
  {
    name: patchToolId('patch_cancel_wake'),
    label: 'patch_cancel_wake',
    category: 'patch',
    description: "Cancels this chat's pending self-wake.",
    params: '(no params)',
  },
  {
    name: patchToolId('patch_watch'),
    label: 'patch_watch',
    category: 'patch',
    description:
      'Runs a shell command as a durable background task the host itself owns, holds a real pid for, and can kill.',
    params: 'command: string, description: string, cwd?: string',
  },
  {
    name: patchToolId('patch_watch_list'),
    label: 'patch_watch_list',
    category: 'patch',
    description: "Lists this chat's background tasks, running and recently finished.",
    params: '(no params)',
  },
  {
    name: patchToolId('patch_watch_output'),
    label: 'patch_watch_output',
    category: 'patch',
    description: "Reads a background task's combined stdout+stderr.",
    params: 'taskId: string, tail?: number',
  },
  {
    name: patchToolId('patch_watch_stop'),
    label: 'patch_watch_stop',
    category: 'patch',
    description: 'Kills a running background task outright, its whole process group.',
    params: 'taskId: string',
  },
  {
    name: patchToolId('patch_watch_webhook'),
    label: 'patch_watch_webhook',
    category: 'patch',
    description: 'Wakes this chat when a webhook fires, for a limited time, scoped to this chat.',
    params: 'filter?: string, message?: string, until?: string, for?: string | number',
  },
  {
    name: patchToolId('patch_watch_webhook_list'),
    label: 'patch_watch_webhook_list',
    category: 'patch',
    description: "Lists this chat's webhook watches.",
    params: '(no params)',
  },
  {
    name: patchToolId('patch_watch_webhook_cancel'),
    label: 'patch_watch_webhook_cancel',
    category: 'patch',
    description: "Ends one of this chat's webhook watches.",
    params: 'id: string',
  },
  {
    name: patchToolId('patch_webhooks'),
    label: 'patch_webhooks',
    category: 'patch',
    description: 'Lists every webhook, with its groups and requests today.',
    params: 'group?: string',
  },
  {
    name: patchToolId('patch_webhook_get'),
    label: 'patch_webhook_get',
    category: 'patch',
    description: 'Shows one webhook in full, with its check and the last request it turned away.',
    params: 'webhook: string, show_secret?: boolean',
  },
  {
    name: patchToolId('patch_webhook_create'),
    label: 'patch_webhook_create',
    category: 'patch',
    description: 'Makes a new webhook and returns its URL and secret.',
    params:
      'name: string, sender: string, secret?: string, check?: object, handshake?: object, groups?: string[]',
  },
  {
    name: patchToolId('patch_webhook_update'),
    label: 'patch_webhook_update',
    category: 'patch',
    description: 'Changes a webhook: its name, sender, secret, check or handshake.',
    params:
      'webhook: string, name?: string, sender?: string, secret?: string, check?: object, handshake?: object | null',
  },
  {
    name: patchToolId('patch_webhook_rotate_secret'),
    label: 'patch_webhook_rotate_secret',
    category: 'patch',
    description: "Replaces a webhook's secret, optionally keeping the old one for a while.",
    params: 'webhook: string, keep_old_for?: string',
  },
  {
    name: patchToolId('patch_webhook_end_previous_secret'),
    label: 'patch_webhook_end_previous_secret',
    category: 'patch',
    description: 'Stops accepting the old secret now.',
    params: 'webhook: string',
  },
  {
    name: patchToolId('patch_webhook_delete'),
    label: 'patch_webhook_delete',
    category: 'patch',
    description: 'Deletes a webhook.',
    params: 'webhook: string',
  },
  {
    name: patchToolId('patch_webhook_groups'),
    label: 'patch_webhook_groups',
    category: 'patch',
    description: 'Lists the webhook groups and the webhooks in each.',
    params: '(no params)',
  },
  {
    name: patchToolId('patch_webhook_group_create'),
    label: 'patch_webhook_group_create',
    category: 'patch',
    description: 'Makes a group of webhooks.',
    params: 'name: string, webhooks?: string[]',
  },
  {
    name: patchToolId('patch_webhook_group_rename'),
    label: 'patch_webhook_group_rename',
    category: 'patch',
    description: 'Renames a group.',
    params: 'group: string, name: string',
  },
  {
    name: patchToolId('patch_webhook_group_delete'),
    label: 'patch_webhook_group_delete',
    category: 'patch',
    description: 'Deletes a group; its webhooks stay.',
    params: 'group: string',
  },
  {
    name: patchToolId('patch_webhook_group_add'),
    label: 'patch_webhook_group_add',
    category: 'patch',
    description: 'Puts webhooks in a group.',
    params: 'group: string, webhooks: string[]',
  },
  {
    name: patchToolId('patch_webhook_group_remove'),
    label: 'patch_webhook_group_remove',
    category: 'patch',
    description: 'Takes webhooks out of a group.',
    params: 'group: string, webhooks: string[]',
  },
  {
    name: patchToolId('patch_webhook_requests'),
    label: 'patch_webhook_requests',
    category: 'patch',
    description: 'Reads the requests a webhook or group has received, newest first.',
    params:
      'webhook?: string, group?: string, filter?: string, since?: string, last?: number, limit?: number, cursor?: string',
  },
  {
    name: patchToolId('patch_webhook_request'),
    label: 'patch_webhook_request',
    category: 'patch',
    description: 'Reads one request in full, with why it was turned away if it was.',
    params: 'id: string',
  },
  {
    name: patchToolId('patch_subscribe'),
    label: 'patch_subscribe',
    category: 'patch',
    description: 'Wakes this chat when a webhook or group gets a matching request.',
    params: 'webhook?: string, group?: string, filter: string, description: string',
  },
  {
    name: patchToolId('patch_subscription_update'),
    label: 'patch_subscription_update',
    category: 'patch',
    description: "Changes a subscription's filter or description.",
    params: 'subscription: string, filter?: string, description?: string',
  },
  {
    name: patchToolId('patch_subscriptions'),
    label: 'patch_subscriptions',
    category: 'patch',
    description: "Lists this chat's subscriptions.",
    params: '(no params)',
  },
  {
    name: patchToolId('patch_unsubscribe'),
    label: 'patch_unsubscribe',
    category: 'patch',
    description: 'Ends a subscription.',
    params: 'subscription: string',
  },
  {
    name: patchToolId('patch_history'),
    label: 'patch_history',
    category: 'patch',
    description: "Reads another chat's history, paginated.",
    params: 'chatId: string, fromSeq?: number, limit?: number',
  },
  {
    name: patchToolId('patch_list_chats'),
    label: 'patch_list_chats',
    category: 'patch',
    description: 'Lists every chat the user has, across every host on the account.',
    params: "archived?: 'only' | 'include'",
  },
  {
    name: patchToolId('patch_stop'),
    label: 'patch_stop',
    category: 'patch',
    description: "Stops a chat's in-flight turn.",
    params: 'chatId: string',
  },
  {
    name: patchToolId('patch_speak'),
    label: 'patch_speak',
    category: 'patch',
    description: 'Says something out loud on a voice device in the house.',
    params: 'message: string, deviceId?: string',
  },
  {
    name: patchToolId('patch_phone'),
    label: 'patch_phone',
    category: 'patch',
    description:
      'Controls the linked phone (experimental): media keys, podcast links, APK installs.',
    params: 'command: object',
  },
  {
    name: patchToolId('patch_ask_human'),
    label: 'patch_ask_human',
    category: 'patch',
    description:
      'Says the agent is blocked until the user does something themselves, in the world.',
    params: 'task: string, why?: string, until?: string',
  },
  {
    name: patchToolId('patch_surface'),
    label: 'patch_surface',
    category: 'patch',
    description:
      'Brings this chat back into view with a one-line finding on its row, and notifies the user.',
    params: 'summary: string',
  },
  {
    name: patchToolId('patch_call'),
    label: 'patch_call',
    category: 'patch',
    description:
      'Rings the user phone-style, dropping them into a voice call against this chat on accept.',
    params: 'chatId?: string, message?: string',
  },
  {
    name: patchToolId('patch_browser_open'),
    label: 'patch_browser_open',
    category: 'patch',
    description:
      'Opens a URL in a real browser on the host and returns a tabId for the other browser tools.',
    params: "url: string, profile?: 'logged-in' | 'logged-out'",
  },
  {
    name: patchToolId('patch_browser_read'),
    label: 'patch_browser_read',
    category: 'patch',
    description:
      "Reads a tab's page: an element snapshot with stable refs (iframes and shadow DOM included), its full text, structured tables and lists, or the accessibility tree.",
    params:
      "tabId: string, mode?: 'snapshot' | 'text' | 'structured' | 'accessibility', ref?: string, maxChars?: number",
  },
  {
    name: patchToolId('patch_browser_click'),
    label: 'patch_browser_click',
    category: 'patch',
    description: 'Clicks the element at a ref with a real mouse event.',
    params: 'tabId: string, ref: string',
  },
  {
    name: patchToolId('patch_browser_type'),
    label: 'patch_browser_type',
    category: 'patch',
    description: 'Types text into the element at a ref as real, human-paced keystrokes.',
    params: 'tabId: string, ref: string, text: string, submit?: boolean',
  },
  {
    name: patchToolId('patch_browser_fill_form'),
    label: 'patch_browser_fill_form',
    category: 'patch',
    description: 'Fills several form fields — text, checkboxes, selects — in one call.',
    params: 'tabId: string, fields: { ref: string, value: string }[]',
  },
  {
    name: patchToolId('patch_browser_select'),
    label: 'patch_browser_select',
    category: 'patch',
    description: "Sets a <select> at a ref to a given option's value.",
    params: 'tabId: string, ref: string, value: string',
  },
  {
    name: patchToolId('patch_browser_upload'),
    label: 'patch_browser_upload',
    category: 'patch',
    description: 'Attaches local file(s) to a file input or to the file chooser a button opens.',
    params: 'tabId: string, filePaths: string[], ref?: string',
  },
  {
    name: patchToolId('patch_browser_screenshot'),
    label: 'patch_browser_screenshot',
    category: 'patch',
    description: "Takes a PNG screenshot of a tab's viewport, the whole page, or one element.",
    params: 'tabId: string, ref?: string, fullPage?: boolean',
  },
  {
    name: patchToolId('patch_browser_tabs'),
    label: 'patch_browser_tabs',
    category: 'patch',
    description: 'Lists every open browser tab on this host.',
    params: '(no params)',
  },
  {
    name: patchToolId('patch_browser_navigate'),
    label: 'patch_browser_navigate',
    category: 'patch',
    description: 'Moves an existing tab: go to a URL, back, forward or reload.',
    params: "tabId: string, action: 'goto' | 'back' | 'forward' | 'reload', url?: string",
  },
  {
    name: patchToolId('patch_browser_switch_tab'),
    label: 'patch_browser_switch_tab',
    category: 'patch',
    description: 'Brings a tab to the front.',
    params: 'tabId: string',
  },
  {
    name: patchToolId('patch_browser_wait'),
    label: 'patch_browser_wait',
    category: 'patch',
    description:
      'Waits for text, an element, a URL change, idle network or a pause, and fails clearly on timeout.',
    params:
      'tabId: string, text?: string, textGone?: string, selector?: string, state?: string, ref?: string, url?: string, networkIdle?: boolean, ms?: number, timeoutMs?: number',
  },
  {
    name: patchToolId('patch_browser_interact'),
    label: 'patch_browser_interact',
    category: 'patch',
    description:
      'Hovers, scrolls to an element, drags, presses keys on an element, selects text, copies, pastes and reads or writes the clipboard.',
    params:
      'tabId: string, action: string, ref?: string, selector?: string, toRef?: string, toSelector?: string, keys?: string[], text?: string',
  },
  {
    name: patchToolId('patch_browser_dialog'),
    label: 'patch_browser_dialog',
    category: 'patch',
    description: 'Answers the next confirm or prompt, or lists the dialogs a tab has shown.',
    params: 'tabId: string, accept?: boolean, promptText?: string',
  },
  {
    name: patchToolId('patch_browser_downloads'),
    label: 'patch_browser_downloads',
    category: 'patch',
    description: 'Lists files the browser downloaded, saved on the host.',
    params: 'tabId?: string, waitSeconds?: number',
  },
  {
    name: patchToolId('patch_browser_state'),
    label: 'patch_browser_state',
    category: 'patch',
    description:
      'Gets, sets, saves, loads or clears cookies and localStorage, for using a saved sign-in.',
    params:
      "tabId: string, action: 'get' | 'set' | 'save' | 'load' | 'clear', domain?: string, path?: string, cookies?: object[] | boolean, origins?: object[], localStorage?: object | boolean",
  },
  {
    name: patchToolId('patch_browser_eval'),
    label: 'patch_browser_eval',
    category: 'patch',
    description: 'Runs JavaScript in the page and returns its value.',
    params: 'tabId: string, expression: string, frameUrl?: string',
  },
  {
    name: patchToolId('patch_browser_console'),
    label: 'patch_browser_console',
    category: 'patch',
    description: "Reads a tab's console messages and page errors.",
    params: 'tabId: string, level?: string, limit?: number, clear?: boolean',
  },
  {
    name: patchToolId('patch_browser_network'),
    label: 'patch_browser_network',
    category: 'patch',
    description: "Lists a tab's network requests, or returns one response body.",
    params: 'tabId: string, urlContains?: string, limit?: number, clear?: boolean, bodyOf?: number',
  },
  {
    name: patchToolId('patch_browser_viewport'),
    label: 'patch_browser_viewport',
    category: 'patch',
    description: 'Resizes a tab, emulates a named device, or resets it.',
    params: 'tabId: string, width?: number, height?: number, device?: string, reset?: boolean',
  },
  {
    name: patchToolId('patch_browser_mouse'),
    label: 'patch_browser_mouse',
    category: 'patch',
    description: 'Clicks, hovers, drags or scrolls at pixel coordinates and returns a screenshot.',
    params:
      'tabId: string, action: string, x: number, y: number, toX?: number, toY?: number, scrollX?: number, scrollY?: number',
  },
  {
    name: patchToolId('patch_browser_key'),
    label: 'patch_browser_key',
    category: 'patch',
    description: 'Presses keys or chords into the focused element and returns a screenshot.',
    params: 'tabId: string, keys: string[]',
  },
  {
    name: patchToolId('patch_browser_handoff'),
    label: 'patch_browser_handoff',
    category: 'patch',
    description:
      'Hands a browser tab to the user to sign in, pass 2FA or approve consent, and waits for them to finish without seeing what they enter.',
    params: 'tabId: string, reason: string, callbackPort?: number, timeoutSeconds?: number',
  },
  {
    name: patchToolId('patch_browser_close'),
    label: 'patch_browser_close',
    category: 'patch',
    description: 'Closes a browser tab.',
    params: 'tabId: string',
  },
  {
    name: patchToolId('patch_screen_status'),
    label: 'patch_screen_status',
    category: 'patch',
    description:
      'Says what screen control can do on this computer right now and which apps are running.',
    params: '(no params)',
  },
  {
    name: patchToolId('patch_screen_open'),
    label: 'patch_screen_open',
    category: 'patch',
    description: 'Opens an app, file or address on this computer.',
    params: 'app?: string, path?: string, url?: string',
  },
  {
    name: patchToolId('patch_screen_look'),
    label: 'patch_screen_look',
    category: 'patch',
    description: "Reads an app's accessibility tree: its windows and controls, each with a ref.",
    params: 'app?: string, maxChars?: number',
  },
  {
    name: patchToolId('patch_screen_act'),
    label: 'patch_screen_act',
    category: 'patch',
    description: 'Presses, focuses, fills or raises a control by its ref.',
    params: 'ref: string, action: string, value?: string',
  },
  {
    name: patchToolId('patch_screen_screenshot'),
    label: 'patch_screen_screenshot',
    category: 'patch',
    description: "Takes a picture of this computer's screen.",
    params: '(no params)',
  },
  {
    name: patchToolId('patch_screen_mouse'),
    label: 'patch_screen_mouse',
    category: 'patch',
    description: 'Clicks, drags or scrolls at a point on the screen and returns a screenshot.',
    params:
      'action: string, x: number, y: number, toX?: number, toY?: number, scrollX?: number, scrollY?: number',
  },
  {
    name: patchToolId('patch_screen_keys'),
    label: 'patch_screen_keys',
    category: 'patch',
    description: 'Presses keys or chords into whatever has focus on this computer.',
    params: 'keys: string[]',
  },
  {
    name: patchToolId('patch_screen_type'),
    label: 'patch_screen_type',
    category: 'patch',
    description: 'Types text into whatever has focus on this computer.',
    params: 'text: string',
  },
];

/** The full toggleable inventory shown in the Tools sheet, native first. */
export const TOOL_CATALOG: ToolCatalogEntry[] = [...NATIVE_TOOLS, ...PATCH_TOOLS];

/** Friendly display name for a tool id — strips the MCP server prefix, if any. */
export function toolLabel(name: string): string {
  return name.startsWith(PATCH_MCP_PREFIX) ? name.slice(PATCH_MCP_PREFIX.length) : name;
}

/**
 * Looks a tool up in the curated catalog, falling back to a generic entry for
 * one the catalog doesn't enumerate — an MCP tool from a server this list
 * hasn't been updated for yet, say. Mirrors `packages/web/src/lib/
 * toolsCatalog.ts`'s `describeTool` so an uncatalogued tool still renders a
 * readable label instead of its raw wire id.
 */
export function describeTool(name: string): ToolCatalogEntry {
  const known = TOOL_CATALOG.find((t) => t.name === name);
  if (known) return known;
  return {
    name,
    label: toolLabel(name),
    category: name.startsWith(PATCH_MCP_PREFIX) ? 'patch' : 'native',
    description: 'No catalog description — this tool is not in the curated inventory.',
    params: '(definition unavailable)',
  };
}
