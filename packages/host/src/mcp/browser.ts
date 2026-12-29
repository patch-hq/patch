import { z } from 'zod';
import * as contract from '@patch/wire/control';
import type { RouteDef, RouteInput } from '@patch/wire/control';
import { definedOnly, screenshotResult, type ToolCtx } from './ctx.js';

const TAB_ID_PARAM = 'The tabId returned by patch_browser_open (or listed by patch_browser_tabs).';

type AllKeys<T> = T extends unknown ? keyof T : never;
/** The field names of a route's body. */
type BodyKey<D extends RouteDef> = D extends { body: infer B extends z.ZodTypeAny }
  ? AllKeys<z.input<B>>
  : never;

export function registerBrowser(ctx: ToolCtx): void {
  const { server, run, call, branchId, enableBrowserTools } = ctx;
  // A tool whose arguments are forwarded as the route's body. They may be looser than the
  // body (the host validates it), but every one must name a field of it.
  const browserTool = <D extends RouteDef, S extends Record<string, z.ZodTypeAny>>(
    name: string,
    description: string,
    blurb: string,
    entry: D,
    inputSchema: S & { [K in keyof S]: K extends BodyKey<D> ? S[K] : never },
  ): void => {
    const shape: Record<string, z.ZodTypeAny> = inputSchema;
    server.registerTool(
      name,
      { _meta: { blurb }, description, inputSchema: shape },
      async (args: Record<string, unknown>) =>
        run(entry, { body: definedOnly(args) } as RouteInput<D>),
    );
  };
  const tabIdArg = z.string().min(1).describe(TAB_ID_PARAM);
  const refArg = z.string().min(1).describe('A ref from patch_browser_read.');

  server.registerTool(
    'patch_browser_open',
    {
      _meta: {
        blurb:
          'Opens a URL in a real browser on this computer and returns a tabId for the other browser tools.',
      },
      description:
        'Open a URL in a REAL browser on this computer (Chrome/Chromium, never headless, a normal fingerprint with no automation flags) and return a tabId for the other patch_browser_* tools. If the page has not finished loading after 30 seconds (a bot check such as "verify you are human"), the tab is kept and the result carries `loading: true` — hand the tab to the user with patch_browser_handoff rather than retrying. `profile` (default "logged-in") picks which cookies it carries: "logged-in" is the ONE persistent profile shared by every chat on this computer, so a site logged into once stays logged in; "logged-out" is a throwaway profile with no cookies, for a task that must run signed out. Fails clearly, with no fallback to another browser, if this computer has no browser component installed. This is the entry point to the browser: the rest of the patch_browser_* tools (read, click, type, navigate, screenshot, …) are switched on for the session by the first successful call here. Use patch_browser_read next to see the page. The user can watch any tab live and take it over at any time: while they drive it your patch_browser_* calls on that tab wait, and when they hand it back the call that waited fails with `user_was_driving` — read the page again before acting, because they may have changed it.',
      inputSchema: {
        url: z.string().min(1),
        profile: z.enum(['logged-in', 'logged-out']).optional(),
      },
    },
    async ({ url, profile }) => {
      const res = await run(contract.browserOpen, {
        body: definedOnly({ url, profile }),
      });
      enableBrowserTools();
      return res;
    },
  );

  browserTool(
    'patch_browser_read',
    'Read the tab\'s page. `mode` "snapshot" (default): title, url, and a flat list of every visible interactive element (links, buttons, form fields, headings) across iframes and open shadow DOM, each with a `ref` — pass that ref to patch_browser_click/_type/_fill_form/_select/_upload/_interact. Refs are stable: an element keeps its ref across reads and a ref only stops resolving when the element leaves the page. "text": the page\'s whole visible text (or only the element at `ref`), not cut to a label. "structured": headings, tables (headers + rows), lists, links and the article body as data. "accessibility": the browser\'s accessibility tree. Output over `maxChars` (default 50000) is cut and flagged `truncated`. `notices` tells you once if the tab crashed or its browser closed and was reopened; `fileChooserOpen` means a file chooser is waiting for patch_browser_upload.',
    "Reads a tab's page: an element snapshot with stable refs (iframes and shadow DOM included), its full text, structured tables and lists, or the accessibility tree.",
    contract.browserRead,
    {
      tabId: tabIdArg,
      mode: z.enum(['snapshot', 'text', 'structured', 'accessibility']).optional(),
      ref: z
        .string()
        .min(1)
        .optional()
        .describe('Limit "text" or "accessibility" to this element.'),
      maxChars: z.number().int().min(100).max(500000).optional(),
    },
  );

  browserTool(
    'patch_browser_click',
    'Click the element at `ref` (from patch_browser_read) with a real mouse event. Ask the user first before a click that is irreversible — submitting a payment, sending a message, placing an order, deleting something.',
    'Clicks the element at a ref with a real mouse event.',
    contract.browserClick,
    { tabId: tabIdArg, ref: z.string().min(1) },
  );

  browserTool(
    'patch_browser_type',
    'Type `text` into the element at `ref` as real keystrokes, human-paced — not a value set directly. `submit` (default false) presses Enter afterwards. Ask the user first before typing and submitting something irreversible (e.g. sending a message).',
    'Types text into the element at a ref as real, human-paced keystrokes.',
    contract.browserType,
    {
      tabId: tabIdArg,
      ref: z.string().min(1),
      text: z.string(),
      submit: z.boolean().optional(),
    },
  );

  browserTool(
    'patch_browser_fill_form',
    'Fill several fields of a form in one call: `fields` is a list of `{ref, value}` from patch_browser_read\'s snapshot. Handles text inputs, checkboxes/radios ("true"/"false") and <select>s. Does NOT submit the form — call patch_browser_click on the submit button after, and ask the user first if submitting is irreversible (a payment, a booking, a message).',
    'Fills several form fields — text, checkboxes, selects — in one call.',
    contract.browserFillForm,
    {
      tabId: tabIdArg,
      fields: z.array(z.object({ ref: z.string().min(1), value: z.string() })).min(1),
    },
  );

  browserTool(
    'patch_browser_select',
    "Set a <select> at `ref` (from patch_browser_read) to `value` (an option's value or visible text).",
    "Sets a <select> at a ref to a given option's value.",
    contract.browserSelect,
    {
      tabId: tabIdArg,
      ref: z.string().min(1),
      value: z.string(),
    },
  );

  browserTool(
    'patch_browser_upload',
    'Attach one or more local files (absolute paths on THIS computer). `ref` (from patch_browser_read) may be a file input, or the button that opens a file chooser — it is clicked and the chooser filled. Omit `ref` when a click you already made opened a chooser (patch_browser_read says `fileChooserOpen`).',
    'Attaches local file(s) to a file input or to the file chooser a button opens.',
    contract.browserUpload,
    {
      tabId: tabIdArg,
      ref: z.string().min(1).optional(),
      filePaths: z
        .array(z.string().min(1))
        .min(1)
        .describe('Absolute paths of the files to attach, on this computer.'),
    },
  );

  server.registerTool(
    'patch_browser_screenshot',
    {
      _meta: {
        blurb: "Takes a PNG screenshot of a tab's viewport, the whole page, or one element.",
      },
      description:
        "A PNG screenshot of the tab's viewport, to see what patch_browser_read's text cannot (layout, an image, a captcha/bot check). `ref` shoots just that element; `fullPage` shoots the whole scrollable page.",
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        ref: z.string().min(1).optional(),
        fullPage: z.boolean().optional(),
      },
    },
    async ({ tabId, ref, fullPage }) => {
      const res = await call(contract.browserScreenshot, {
        body: definedOnly({ tabId, ref, fullPage }),
      });
      return { content: [{ type: 'image' as const, data: res.data, mimeType: res.mimeType }] };
    },
  );

  server.registerTool(
    'patch_browser_mouse',
    {
      _meta: {
        blurb: 'Clicks, hovers, drags or scrolls at pixel coordinates and returns a screenshot.',
      },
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
      const res = await call(contract.browserMouse, {
        body: definedOnly({ tabId, ...rest }),
      });
      return screenshotResult(res);
    },
  );

  server.registerTool(
    'patch_browser_key',
    {
      _meta: { blurb: 'Presses keys or chords into the focused element and returns a screenshot.' },
      description:
        'Press keys into whatever has focus, in order: key names ("Enter", "Tab", "Escape", "ArrowDown", "PageDown", "a") or chords ("Control+a", "Shift+Tab", "Meta+c"). Use after patch_browser_mouse focuses something, or for shortcuts and navigation keys patch_browser_type cannot send. Returns a fresh screenshot of the result. Ask the user first before a key press that is irreversible (Enter on a payment or send).',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        keys: z.array(z.string().min(1)).min(1),
      },
    },
    async ({ tabId, keys }) => {
      const res = await call(contract.browserKey, {
        body: { tabId, keys },
      });
      return screenshotResult(res);
    },
  );

  server.registerTool(
    'patch_browser_handoff',
    {
      _meta: {
        blurb:
          'Hands a browser tab to the user to sign in, pass 2FA or approve consent, and waits for them to finish without seeing what they enter.',
      },
      description:
        'Hand a browser tab to the user so THEY can do what you must not or cannot: type a password, pass 2FA, solve a captcha, approve an OAuth consent screen. The user sees the tab live in this chat, clicks and types into it, and taps Done; this call blocks until they do (or decline, or `timeoutSeconds` passes, default 600) and returns { outcome: done|cancelled|timeout|tab_closed|callback, url }. What they see and type is NEVER shown to you, and `url` has its query and fragment removed. While the hand-off is open every other patch_browser_* tool refuses that tab. Afterwards call patch_browser_read to see where the page ended up. For an OAuth flow whose redirect is http://localhost:<port>/…, pass that port as `callbackPort` (the process listening on it must already be running on this computer): the redirect is delivered to it for you without you ever seeing the authorization code, and the hand-off ends with outcome `callback`. `reason` is shown to the user — say plainly what they need to do. To let the user LOOK at a page for review (a local app on this headless computer, say) set `share: true`: the call returns at once with { shared, handoffId, url }, the tab stays open to them with no timeout, you keep full use of the tab and see its content as usual, and their feedback arrives as ordinary chat messages. It ends when they close the view or the tab closes; do not combine with `callbackPort` or `timeoutSeconds`.',
      inputSchema: {
        tabId: z.string().min(1).describe(TAB_ID_PARAM),
        reason: z.string().min(1),
        callbackPort: z.number().int().min(1).max(65535).optional(),
        timeoutSeconds: z.number().int().min(10).max(3600).optional(),
        share: z.boolean().optional(),
      },
    },
    async ({ tabId, reason, callbackPort, timeoutSeconds, share }) =>
      run(contract.browserHandoff, {
        body: definedOnly({
          tabId,
          reason,
          branchId,
          share,
          callbackPort,
          timeoutSeconds,
        }),
      }),
  );

  browserTool(
    'patch_browser_navigate',
    'Move an EXISTING tab: `goto` a url, go `back` or `forward` in its history, or `reload`. Returns { title, url, status? }. patch_browser_open is for a new tab; this keeps the tab, its cookies and its place in the tab list. Call patch_browser_read after.',
    'Moves an existing tab: go to a URL, back, forward or reload.',
    contract.browserNavigate,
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
    'Brings a tab to the front.',
    contract.browserSwitchTab,
    { tabId: tabIdArg },
  );
  browserTool(
    'patch_browser_wait',
    'Wait for the page instead of guessing: `text` to appear, `textGone` to vanish, a CSS `selector` to reach `state` (default visible), a `ref` to leave the page (or reach `state`), the address to contain `url`, the network to go idle (`networkIdle`), or a plain pause `ms` (max 30000). Several conditions are waited for in turn. Fails clearly after `timeoutMs` (default 30000, max 120000) — a timeout means the thing did not happen, so look at the page rather than retrying blindly.',
    'Waits for text, an element, a URL change, idle network or a pause, and fails clearly on timeout.',
    contract.browserWait,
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
    'Hovers, scrolls to an element, drags, presses keys on an element, selects text, copies, pastes and reads or writes the clipboard.',
    contract.browserInteract,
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
    'Answers the next confirm or prompt, or lists the dialogs a tab has shown.',
    contract.browserDialog,
    {
      tabId: tabIdArg,
      accept: z.boolean().optional(),
      promptText: z.string().optional(),
    },
  );
  browserTool(
    'patch_browser_downloads',
    'Files the browser downloaded, saved on THIS computer: { filename, path, bytes, state: saving|done|failed }. Give `tabId` for one tab or omit it for all. `waitSeconds` waits for downloads still saving. Open the `path` with your ordinary file tools.',
    'Lists files the browser downloaded, saved on this computer.',
    contract.browserDownloads,
    {
      tabId: z.string().min(1).optional().describe(TAB_ID_PARAM),
      waitSeconds: z.number().int().min(0).max(120).optional(),
    },
  );
  browserTool(
    'patch_browser_state',
    'Cookies and localStorage of the tab\'s browser profile, e.g. to sign in with a saved session. `action`: get (cookies + localStorage origins; the values ARE returned to you), set (`cookies`, `origins` [{origin, localStorage:[{name,value}]}], and/or `localStorage` {key:value} for the page\'s own origin), save (write the state to `path` on this computer, mode 600 — returns only counts, so secrets stay out of the conversation), load (apply a state file from `path`), clear (`cookies` and/or `localStorage`). The "logged-in" profile is shared by every chat on this computer: what you set stays set. It works on the sites your own tabs are on; name any other in `sites`, or in what you set or load. A person is asked before get or save on the "logged-in" profile, and before anything on another site. To use a site you need neither: open it.',
    'Gets, sets, saves, loads or clears cookies and localStorage, for using a saved sign-in.',
    contract.browserState,
    {
      tabId: tabIdArg,
      action: z.enum(['get', 'set', 'save', 'load', 'clear']),
      sites: z
        .union([z.literal('all'), z.array(z.string().min(1)).min(1)])
        .optional()
        .describe(
          'get/save/clear: whose sign-ins, as addresses (["https://example.com"]) or "all". Default: the sites your own tabs are on.',
        ),
      path: z.string().min(1).optional().describe('save/load: an absolute path on this computer.'),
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
    'Runs JavaScript in the page and returns its value.',
    contract.browserEval,
    {
      tabId: tabIdArg,
      expression: z.string().min(1),
      frameUrl: z.string().min(1).optional(),
    },
  );
  browserTool(
    'patch_browser_console',
    "The tab's console messages and uncaught page errors since it opened (last 500): { type, text, url }. `level` filters (log, warning, error, pageerror …), `limit` the newest N (default 100), `clear` empties the buffer.",
    "Reads a tab's console messages and page errors.",
    contract.browserConsole,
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
    "Lists a tab's network requests, or returns one response body.",
    contract.browserNetwork,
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
    'Resizes a tab, emulates a named device, or resets it.',
    contract.browserViewport,
    {
      tabId: tabIdArg,
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      device: z.string().min(1).optional(),
      reset: z.boolean().optional(),
    },
  );

  server.registerTool(
    'patch_browser_tabs',
    {
      _meta: { blurb: 'Lists every open browser tab on this computer.' },
      description:
        'List every open browser tab on this computer — tabId, title, url, profile, and `openerTabId` for a tab a link opened — across this chat, the one that started it and those it started. A tab that crashed, or whose browser closed, is reopened for you the next time you use it.',
      inputSchema: {},
    },
    async () => run(contract.browserTabs, {}),
  );

  browserTool(
    'patch_browser_close',
    'Close a browser tab opened with patch_browser_open. A "logged-out" tab\'s throwaway cookies go with it.',
    'Closes a browser tab.',
    contract.browserClose,
    { tabId: tabIdArg },
  );
}
