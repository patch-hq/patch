import { z } from 'zod';
import * as contract from '@patch/wire/control';
import type { RouteInput } from '@patch/wire/control';
import { definedOnly, isoToMs, type ToolCtx } from './ctx.js';

export function registerScreens(ctx: ToolCtx): void {
  const { server, run } = ctx;

  const screenCall = (body: RouteInput<typeof contract.screens>['body']) =>
    run(contract.screens, { body });
  const SCREEN_WHICH =
    'Which screen: its name or id (from patch_list_screens). Empty when there is only one.';
  const PAGE_WHICH =
    'Which page: its id or title (from patch_list_screens). Empty when only one page is showing.';
  server.registerTool(
    'patch_list_screens',
    {
      _meta: {
        blurb: 'Reads the screens that are set up, whether each is online and what it shows.',
      },
      description:
        "The screens the user has set up: each one's name and id, whether it is online, the pages it is showing, and what each page last saved with `patch.save` (what the user has ticked or tapped, and when). Read-only.",
      inputSchema: {},
    },
    async () => screenCall({ action: 'list' }),
  );
  server.registerTool(
    'patch_show_on_screen',
    {
      _meta: { blurb: 'Puts an HTML page on a screen, as a tab or filling the whole screen.' },
      description:
        "Put a page on a screen. `html` is a complete HTML page drawn in a plain box (a recipe, a chart, a full-page image: whatever you build); it runs sandboxed and cannot reach Patch. One page fills the screen; more become tabs the user can close. Timers and the clock are Patch's own, drawn over your page: do not draw them. A page the user taps (ticks, steps) should keep its state with `patch.save(obj)` on every change and draw itself from `patch.state` (the last saved object, or null) when it loads: that survives patch_update_screen, and you read it with patch_list_screens. Saving does not wake you. Returns the page id for patch_update_screen and patch_remove_from_screen.",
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
      _meta: { blurb: 'Replaces, renames or reframes a page already on a screen.' },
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
      _meta: { blurb: 'Takes a page off a screen, back to the clock when none is left.' },
      description:
        'Take a page off a screen. With nothing left showing, the screen goes back to the clock.',
      inputSchema: {
        screen: z.string().optional().describe(SCREEN_WHICH),
        page: z.string().optional().describe(PAGE_WHICH),
      },
    },
    async (args) => screenCall({ action: 'remove', ...args }),
  );

  const CARD_WHICH =
    'Which card: its id or text (from patch_list_cards). Empty when only one is showing.';
  server.registerTool(
    'patch_show_card',
    {
      _meta: {
        blurb:
          'Leaves a small glance card on idle screens and in the app, until dismissed or expired.',
      },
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
      return screenCall(
        definedOnly({
          action: 'show_card' as const,
          text,
          detail,
          until: until === undefined ? undefined : isoToMs(until),
          screens,
        }),
      );
    },
  );
  server.registerTool(
    'patch_list_cards',
    {
      _meta: { blurb: 'Reads the glance cards showing now.' },
      description:
        'The glance cards showing now, with where each is and when it expires. Read-only.',
      inputSchema: {},
    },
    async () => screenCall({ action: 'list_cards' }),
  );
  server.registerTool(
    'patch_dismiss_card',
    {
      _meta: { blurb: 'Takes a glance card down everywhere.' },
      description: 'Take a glance card down, everywhere.',
      inputSchema: { card: z.string().optional().describe(CARD_WHICH) },
    },
    async (args) => screenCall({ action: 'dismiss_card', ...args }),
  );

  const TV_WHICH =
    'Which TV: its name or id (from patch_list_screens). Empty when there is only one.';
  server.registerTool(
    'patch_tv_status',
    {
      _meta: {
        blurb: 'Reads what is on the TV: the app, playing or paused, and the title when known.',
      },
      description:
        'What is on the TV: the app, playing or paused, and the title when known. Read-only.',
      inputSchema: { tv: z.string().optional().describe(TV_WHICH) },
    },
    async ({ tv }) =>
      screenCall(definedOnly({ action: 'tv_status' as const, screen: tv || undefined })),
  );
  server.registerTool(
    'patch_tv_open',
    {
      _meta: {
        blurb:
          'Opens an app on the TV by name, or a link, unless it is bedtime and the PIN has not been entered.',
      },
      description:
        "Open an app on the TV by name, or a link (YouTube links open straight to the video). Refused during the TV's bedtime unless the PIN has been entered on the TV that night.",
      inputSchema: {
        tv: z.string().optional().describe(TV_WHICH),
        target: z.string().describe('An app name, or a link.'),
      },
    },
    async ({ tv, target }) =>
      screenCall(definedOnly({ action: 'tv_open' as const, target, screen: tv || undefined })),
  );
  server.registerTool(
    'patch_tv_control',
    {
      _meta: {
        blurb: 'Plays, pauses, seeks, sets the volume, puts the TV on standby or wakes it.',
      },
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
      screenCall(
        definedOnly({ action: 'tv_control' as const, command, value, screen: tv || undefined }),
      ),
  );
  server.registerTool(
    'patch_tv_show',
    {
      _meta: { blurb: 'Puts a note or an HTML page on the TV screen.' },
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
      screenCall(definedOnly({ action: 'tv_show' as const, ...rest, screen: tv || undefined })),
  );
  server.registerTool(
    'patch_tv_limits',
    {
      _meta: { blurb: "Reads the TV's bedtime, or changes when it starts and ends." },
      description:
        "Read the TV's bedtime, or change it with bedtimeStart and/or bedtimeEnd (HH:MM, the account's time zone). At bedtime the TV goes to standby and a woken TV asks for a PIN.",
      inputSchema: {
        bedtimeStart: z.string().optional(),
        bedtimeEnd: z.string().optional(),
      },
    },
    async (args) => screenCall({ action: 'tv_limits', ...args }),
  );
}
