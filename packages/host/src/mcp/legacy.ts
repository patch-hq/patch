import { z } from 'zod';
import { PhoneCommand } from '@patch/wire';
import * as contract from '../control/contract/index.js';
import type { RouteDef, RouteInput } from '../control/contract/index.js';
import { registerHostLogTool } from '../mcpHostLog.js';
import {
  CHAT_ID_PARAM,
  definedOnly,
  flag,
  screenshotResult,
  toolResult,
  type ToolCtx,
} from './ctx.js';

type AllKeys<T> = T extends unknown ? keyof T : never;
/** The field names of a route's body. */
type BodyKey<D extends RouteDef> = D extends { body: infer B extends z.ZodTypeAny }
  ? AllKeys<z.input<B>>
  : never;
const TAB_ID_PARAM = 'The tabId returned by patch_browser_open (or listed by patch_browser_tabs).';

export function registerLegacy(ctx: ToolCtx): void {
  const { server, call, enableBrowserTools } = ctx;
  const callerChatId = ctx.caller.chatId;
  const callerBranchId = ctx.caller.branchId;

  // ---- patch_history ------------------------------------------------------
  server.registerTool(
    'patch_history',
    {
      description:
        "Paginated read of another chat's record, from the Patch server — for a chat on ANY host, including one whose host is offline. Returns { events, pending, nextFromSeq? }: pending is what the chat is waiting on a person for (an open question or permission request), on every page; events are entries with seq >= fromSeq (default 0), oldest first; pass nextFromSeq as fromSeq for the next page. limit defaults to 50; values above the 200 hard cap are clamped to 200 (not rejected). Use after patch_peek when you need older entries. Every time in the answer (ts, createdAt, lastUpdated, at) also comes as a <name>Spoken field with the clock time and how long ago, in the host's time zone: quote those, never work a time out from the epoch number.",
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
      // callerChatId correlates a cross-host relay to this chat (spec/03 § Cross-chat tools).
      const res = await call(contract.history, {
        params: { id: chatId },
        query: definedOnly({ fromSeq, limit, callerChatId }),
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
      const res = await call(contract.listChats, {
        query: definedOnly({ callerChatId, scope }),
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
      const res = await call(contract.listChats, {
        query: definedOnly({
          callerChatId,
          scope: 'open' as const,
          hidden: flag(hidden),
          jobs: flag(jobs),
          offset,
          limit,
        }),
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
      const res = await call(contract.searchChats, {
        query: definedOnly({ callerChatId, query, limit }),
      });
      return toolResult(res);
    },
  );

  registerHostLogTool(server, call, callerChatId);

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
      const res = await call(contract.activity, {
        query: definedOnly({
          callerChatId,
          since,
          until,
          messagesCursor,
          includeSessions: flag(includeSessions),
          sessionsCursor,
          limit,
        }),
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
      const res = await call(contract.stop, { params: { id: chatId }, body: { callerChatId } });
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
      const body = definedOnly({
        message,
        priority: importance,
        callerChatId,
        deepLink,
        quickReplies,
        spoken,
      });
      const res = await call(contract.notify, { body });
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
      const res = await call(contract.phone, { body: { callerChatId, command } });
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
      const body = definedOnly({ channel: 'speakers' as const, message, callerChatId, deviceId });
      const res = await call(contract.notify, { body });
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
        const res = await call(contract.askHumanDone, { body: { callerChatId } });
        return toolResult(res);
      }
      if (task === undefined) throw new Error('patch_ask_human: task is required');
      const resumeAt = until === undefined ? undefined : Date.parse(until);
      if (resumeAt !== undefined && Number.isNaN(resumeAt)) {
        throw new Error('patch_ask_human: until must be an ISO time');
      }
      const res = await call(contract.askHuman, {
        body: definedOnly({ task, callerChatId, why, items, resumeAt }),
      });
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
      const res = await call(contract.surface, { body: { summary, callerChatId } });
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
      const res = await call(contract.artifact, {
        body: definedOnly({ path, title, callerChatId }),
      });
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
      return toolResult(
        await call(contract.artifactList, { body: definedOnly({ callerChatId, archived }) }),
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
      return toolResult(
        await call(contract.artifactArchive, {
          body: definedOnly({ artifactIds, callerChatId, restore }),
        }),
      );
    },
  );

  // ---- patch_pad_* ---------------------------------------------------------
  const padCall = async (
    body: Omit<RouteInput<typeof contract.pad>['body'], 'callerChatId'>,
  ): Promise<ReturnType<typeof toolResult>> =>
    toolResult(await call(contract.pad, { body: { ...body, callerChatId } }));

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
        await call(contract.meetingNotes, { body: { callerChatId, edit: definedOnly(args) } }),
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
      const res = await call(contract.viewFile, { body: { file_path, callerChatId } });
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
      const res = await call(contract.linkFile, { body: { file_path, callerChatId } });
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
      const res = await call(contract.placeCall, {
        body: definedOnly({ callerChatId, chatId, message }),
      });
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
      const res = await call(contract.endCall, {
        body: definedOnly({ callerChatId, chatId, message }),
      });
      return toolResult(res);
    },
  );

  // ---- patch_switch_call --------------------------------------------------
  server.registerTool(
    'patch_switch_call',
    {
      description:
        "Move the user's open voice call to another chat, as the voice agent's own switch chat does, when the user asks for it (e.g. 'open the mockups chat and switch the call there'). The call carries on in that chat and its voice agent is told where it is. Returns moved:false when no call is open on this chat. Fails with the reason when the name fits no chat or several, or the chat is on another computer: ask the user which.",
      inputSchema: {
        chat: z.string().min(1).describe('The chat to move the call to: its name or id.'),
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to move; defaults to this chat.'),
      },
    },
    async ({ chat, chatId }) => {
      const res = await call(contract.switchCall, {
        body: definedOnly({ callerChatId, chat, chatId }),
      });
      return toolResult(res);
    },
  );
}
