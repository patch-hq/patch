import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, screenshotResult, type ToolCtx } from './ctx.js';

// The patch_screen_* tools (spec/06 § Screen tools): the computer this host runs on.

const ORDER =
  'Use the computer the way that disturbs least: commands and files first, then patch_screen_look and patch_screen_act (the accessibility tree — named controls, no pixels), and pixels (patch_screen_screenshot / patch_screen_mouse) only for what the tree does not show.';
const GATE =
  "Goes through this computer's Screen control mode: it may ask the user first, or refuse if they have turned it off — do not try to get round a refusal. If the system has not yet allowed Patch, the call shows the system's own prompt and waits up to 10 minutes for someone at the computer to allow it. If a person touches the mouse or keyboard while you act, the call fails with user_was_driving: look again before carrying on.";
const IRREVERSIBLE =
  'Ask the user first before anything irreversible: a payment, a sent message, a deletion.';

export function registerScreen(ctx: ToolCtx): void {
  const { server, run, call, caller, enableScreenTools } = ctx;
  const chatId = caller.chatId;

  server.registerTool(
    'patch_screen_status',
    {
      _meta: {
        blurb:
          'Says what screen control can do on this computer right now and which apps are running.',
      },
      description: `What screen control can do on this computer right now, without asking anyone: \`reach\` is "full" (apps, screen, mouse and keyboard), "controls" (apps and keyboard through the accessibility tree, but no display to capture — e.g. a laptop with its lid shut) or "none" (no desktop session). \`blocked\` names a permission the operating system still needs; \`mode\` is the user's setting; \`apps\` lists running apps and which is in front. This is the entry point to screen control: the rest of the patch_screen_* tools are switched on for the session by the first call here. ${ORDER}`,
      inputSchema: {},
    },
    async () => {
      const result = await run(contract.screenStatus, { body: { chatId } });
      enableScreenTools();
      return result;
    },
  );

  server.registerTool(
    'patch_screen_open',
    {
      _meta: { blurb: 'Opens an app, file or address on this computer.' },
      description: `Open an app by name ("Google Chrome", "Calculator"), a file or folder by absolute \`path\`, or a \`url\`, through the system's own opener — exactly one of the three. Returns the app in front afterwards. ${GATE}`,
      inputSchema: {
        app: z.string().min(1).optional(),
        path: z.string().min(1).optional(),
        url: z.string().min(1).optional(),
      },
    },
    async (args) => run(contract.screenOpen, { body: definedOnly({ chatId, ...args }) }),
  );

  server.registerTool(
    'patch_screen_look',
    {
      _meta: {
        blurb: "Reads an app's accessibility tree: its windows and controls, each with a ref.",
      },
      description: `Read an app's accessibility tree: every window and control with a \`ref\`, role, name, value, and whether it is enabled or focused; \`depth\` shows nesting. \`app\` defaults to the app in front. Refs stay stable while the control exists. Works without a display. Password fields read [redacted]. Output past \`maxChars\` (default 50000) is cut and flagged \`truncated\`. ${ORDER} ${GATE}`,
      inputSchema: {
        app: z.string().min(1).optional(),
        maxChars: z.number().int().min(500).max(500000).optional(),
      },
    },
    async (args) => run(contract.screenLook, { body: definedOnly({ chatId, ...args }) }),
  );

  server.registerTool(
    'patch_screen_act',
    {
      _meta: { blurb: 'Presses, focuses, fills or raises a control by its ref.' },
      description: `Act on a control by its \`ref\` from patch_screen_look: "press" (a button, checkbox, menu item), "focus", "set_value" (\`value\` into a field), "show_menu", or "raise" (bring its window to the front). Returns the control afterwards. ${IRREVERSIBLE} ${GATE}`,
      inputSchema: {
        ref: z.string().min(1),
        action: z
          .enum(contract.SCREEN_ACTIONS)
          .describe('press, focus, set_value, show_menu or raise'),
        value: z.string().optional(),
      },
    },
    async (args) => run(contract.screenAct, { body: definedOnly({ chatId, ...args }) }),
  );

  server.registerTool(
    'patch_screen_screenshot',
    {
      _meta: { blurb: "Takes a picture of this computer's screen." },
      description: `A picture of the main display, scaled so its longer side is at most 1600 px. Coordinates for patch_screen_mouse are in this picture. Needs a display; use patch_screen_look where you can. ${GATE}`,
      inputSchema: {},
    },
    async () => screenshotResult(await call(contract.screenScreenshot, { body: { chatId } })),
  );

  server.registerTool(
    'patch_screen_mouse',
    {
      _meta: {
        blurb: 'Clicks, drags or scrolls at a point on the screen and returns a screenshot.',
      },
      description: `Act at coordinates in the last patch_screen_screenshot (x right, y down from its top-left): click, double_click, right_click, move, drag (to toX,toY), scroll (by scrollX/scrollY pixels, positive = down/right). Outside the picture fails. Returns a fresh screenshot. Prefer patch_screen_act when the control has a ref. ${IRREVERSIBLE} ${GATE}`,
      inputSchema: {
        action: z
          .enum(contract.SCREEN_POINTER_ACTIONS)
          .describe('click, double_click, right_click, move, drag or scroll'),
        x: z.number(),
        y: z.number(),
        toX: z.number().optional(),
        toY: z.number().optional(),
        scrollX: z.number().min(-10_000).max(10_000).optional(),
        scrollY: z.number().min(-10_000).max(10_000).optional(),
      },
    },
    async (args) =>
      screenshotResult(
        await call(contract.screenMouse, { body: definedOnly({ chatId, ...args }) }),
      ),
  );

  server.registerTool(
    'patch_screen_keys',
    {
      _meta: { blurb: 'Presses keys or chords into whatever has focus on this computer.' },
      description: `Press keys into whatever has focus, in order: names ("Enter", "Tab", "Escape", "ArrowDown", "a") or chords ("Meta+c", "Shift+Tab", "Control+l"). Meta is Command on macOS and Super on Linux. ${IRREVERSIBLE} ${GATE}`,
      inputSchema: { keys: z.array(z.string().min(1)).min(1) },
    },
    async ({ keys }) => run(contract.screenKeys, { body: { chatId, keys } }),
  );

  server.registerTool(
    'patch_screen_type',
    {
      _meta: { blurb: 'Types text into whatever has focus on this computer.' },
      description: `Type \`text\` into whatever has focus as real keystrokes. Focus the field first (patch_screen_act "focus", or a click). ${GATE}`,
      inputSchema: { text: z.string().min(1) },
    },
    async ({ text }) => run(contract.screenType, { body: { chatId, text } }),
  );
}
