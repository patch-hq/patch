import { z } from 'zod';
import * as contract from '@patch/wire/control';
import type { RouteInput } from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerPads(ctx: ToolCtx): void {
  const { server, run } = ctx;

  const padCall = (body: RouteInput<typeof contract.pad>['body']) => run(contract.pad, { body });

  server.registerTool(
    'patch_pad_create',
    {
      _meta: {
        blurb:
          'Starts a Pad from a folder of screens — a design space you edit directly; your changes come back to the chat.',
      },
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
      padCall(definedOnly({ op: 'create' as const, dir, name, app, device })),
  );

  server.registerTool(
    'patch_pad_update',
    {
      _meta: {
        blurb:
          "Replaces a Pad's screens with the folder's current files; your pending changes stay.",
      },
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
      _meta: { blurb: 'Answers the batch of changes sent from a Pad and marks them done.' },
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
      _meta: { blurb: 'Adds or edits meeting points, research and the summary in this chat.' },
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
      run(contract.meetingNotes, {
        body: { edit: definedOnly(args) },
      }),
  );

  server.registerTool(
    'patch_capture_screen',
    {
      _meta: {
        blurb: 'Reads the real Patch screen the user captured, so the agent sees what they see.',
      },
      description:
        'Read the screen of the REAL Patch app that the user captured for this chat with "Capture this screen" (web: ⌘⇧K), so you can see what they see instead of guessing. Writes the newest capture into this chat folder under captures/<id>/ — page.html (web: the real screen as one self-contained file — real markup, styles and fonts inlined; open it with Playwright to see it, or start a Pad from it) and/or screen.png (open with Read) — and returns { id, surface, route, viewport, takenAt, dir, files }. Build any Patch design from the captured page, not a lookalike. `surface` picks web or phone; default is the newest of either. Fails with a clear message when nothing has been captured for this chat: ask the user to open this chat, run the capture action and call again.',
      inputSchema: {
        surface: z.enum(['web', 'phone']).optional(),
      },
    },
    async ({ surface }) => padCall(definedOnly({ op: 'capture' as const, surface })),
  );

  server.registerTool(
    'patch_pad_list',
    {
      _meta: {
        blurb: 'Lists the Pads this chat owns and whether a batch is waiting on the agent.',
      },
      description:
        'List the Pads this chat owns, with their screens, pending change counts and whether a batch is waiting on you. Pending changes are ones made on the Pad that the user has not sent: collect them with patch_pad_collect instead of asking the user to press Send.',
      inputSchema: {},
    },
    async () => padCall({ op: 'list' }),
  );

  server.registerTool(
    'patch_pad_collect',
    {
      _meta: {
        blurb:
          'Collects the changes you made on a Pad but have not sent, as if you had pressed Send.',
      },
      description:
        'Collect the pending changes on a Pad this chat owns without waiting for the user to press Send; the message says they have not. Draws a picture of each change and delivers them to this chat as the usual [Pad] message, which arrives as your next message; act on it, then patch_pad_update and patch_pad_reply as usual. With nothing pending it sends nothing and returns collected: 0. If an earlier batch is still waiting on a reply it stays open and the new one queues behind it — patch_pad_reply answers the oldest first, so reply once per batch. Returns the Pad with { collected, batchId?, message }.',
      inputSchema: {
        padId: z
          .string()
          .min(1)
          .describe('The Pad id returned by patch_pad_create or patch_pad_list.'),
      },
    },
    async ({ padId }) => padCall({ op: 'collect', padId }),
  );

  server.registerTool(
    'view_file',
    {
      _meta: {
        blurb:
          "Shows an image or HTML file inline in the chat without reading it into the agent's context.",
      },
      description:
        "Show a file to the USER, inline in the chat. The opposite of Read: Read pulls a file into YOUR context to work on; view_file puts it on the user's screen and returns only a short ack, so the contents never enter your context. Use it whenever you want them to LOOK at something — a screenshot or diagram you made or found, a chart, a rendered HTML page, a PDF, or a document you made for them. Images (.png .jpg .jpeg .gif .webp .svg) render as a picture; .mp4 and .webm videos play inline with controls; .pdf renders in a viewer; audio (.mp3 .wav .m4a .ogg .opus .flac .aac) plays in an inline player; .html renders as a live page; Word/Excel/PowerPoint/OpenDocument, .rtf .epub .csv .tsv .txt .md .json and .zip show as a download card (name, size, download link) — use that to hand over a file you produced instead of telling them a path. Images, PDFs and audio 7 MB max, videos and files 50 MB max, pages 2 MB max. file_path may be absolute or relative to the chat folder, but must resolve inside it (or inside the chat's own config dir). Returns { kind, url, name } — having shown it, do not also Read it back to describe it unless asked; they can see it.",
      inputSchema: {
        file_path: z.string().min(1),
      },
    },
    async ({ file_path }) => run(contract.viewFile, { body: { file_path } }),
  );

  server.registerTool(
    'link_file',
    {
      _meta: {
        blurb:
          'Points at a file or folder anywhere on this computer, with buttons to open it or reveal it in the file manager.',
      },
      description:
        "Point the USER at a file or folder that already sits on this computer's disk, anywhere on it. For a text file or a Word document it also publishes a preview of the contents to the Patch server; any other file or folder is only linked. In the chat it shows as a card with the file's name and path, and in the desktop app (when the app is running on this same machine) buttons to open the file or reveal it in Finder / the file manager. Use it when the user needs to go and find or work on a file in place — a project folder, a download, a document you edited — rather than view it inline (that is view_file, which only reaches files inside the chat folder and copies them to the screen). file_path must be absolute or start with ~/. Returns { name, absPath, isDirectory, size? }.",
      inputSchema: {
        file_path: z.string().min(1),
      },
    },
    async ({ file_path }) => run(contract.linkFile, { body: { file_path } }),
  );
}
