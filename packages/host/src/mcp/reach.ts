import { z } from 'zod';
import { PhoneCommand } from '@patch/wire';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerReach(ctx: ToolCtx): void {
  const { server, run, call, caller } = ctx;

  server.registerTool(
    'patch_notify',
    {
      _meta: {
        blurb: 'Sends the user a notification they did not ask for, at a chosen importance.',
      },
      description:
        "Tell the user something they did not ask for right now — a build finished, a watched condition tripped, they are still up at 1am. NOT for replying to a turn they just sent. You choose two things and only two: what to say, and how much it matters. Where it lands is not yours to pick — Patch sends it to every computer, and to the phone as well when they are away from their computer, because only Patch knows where they are. importance: 'silent' makes no sound and asks for nothing now, it is simply there next time they look (a daily summary, a watcher's line); 'normal' is an ordinary notification, skipped on a device that is already showing this chat; 'urgent' goes to every device with a loud, unpleasant sound and is never skipped — only for something that is lost or blocked within the next few minutes and that you have no other way to get in front of them. Anything that can wait, a problem that has lasted a while, a finished job, a missed call or a result is 'normal'; when unsure, choose 'normal'. Tapping it opens this chat, unless deepLink names somewhere better to land (an installed app's custom-scheme or https URI, e.g. the task the notification is about). Your message must NAME where that link goes — say the app or the thing, e.g. 'open it in Citymapper' — because a link the message does not mention is refused and the tap opens this chat instead. quickReplies is at most 2 short strings (e.g. 'Yes', 'Snooze 10 min'); each renders as its own button on the notification that, tapped, sends that exact text back into this chat as the user's reply — use it when you can predict the answer, not as a substitute for asking a real question. spoken (urgent only, max 200 characters) is a short line Patch reads aloud automatically on the user's device when the alert arrives, so they hear it without looking — write it as one plain sentence meant to be heard (no links or formatting), and do not assume they will also read the notification text. If the chat is snoozed the user is not watching its output, but this is still delivered, and the result says {snoozed:true} — so alert them with this for anything they need to see.",
      inputSchema: {
        message: z.string().min(1),
        importance: z.enum(['silent', 'normal', 'urgent']),
        deepLink: z.string().min(1).optional(),
        quickReplies: z.array(z.string().min(1).max(40)).max(2).optional(),
        spoken: z.string().min(1).max(200).optional(),
      },
    },
    async ({ importance, ...rest }) =>
      run(contract.notify, {
        body: definedOnly({ ...rest, priority: importance, callerChatId: caller.chatId }),
      }),
  );

  server.registerTool(
    'patch_phone',
    {
      _meta: {
        blurb: 'Controls the linked phone (experimental): media keys, podcast links, APK installs.',
      },
      description:
        "EXPERIMENTAL. Control the user's linked Android phone from this chat. command.kind 'media' with action play|pause|toggle|next|previous|stop drives whatever music or podcast app is playing; 'podcast' with a url opens that podcast or episode link in the app on the phone that handles it; 'install' with apkUrl and label downloads an APK and opens Android's installer (the user still taps Install). Needs Settings → Experimental features on and the Patch app connected on the phone. Delivery is not confirmed: if the phone is not connected the user is told in their notifications, not you.",
      inputSchema: { command: PhoneCommand },
    },
    async ({ command }) => run(contract.phone, { body: { callerChatId: caller.chatId, command } }),
  );

  server.registerTool(
    'patch_speak',
    {
      _meta: { blurb: 'Says something out loud on a voice device in the house.' },
      description:
        "Say something OUT LOUD on a voice device in the house. A different act from notifying: it fills the room, anyone there hears it, and it is gone — no notification is left behind for later. Use it when the user is in the house and away from screens, and the thing is worth saying to the room. deviceId picks a speaker ('kitchen', 'bedroom'); omit it and Patch picks the one most recently used, or all of them if none was. If no speaker is reachable it falls through to a push.",
      inputSchema: {
        message: z.string().min(1),
        deviceId: z.string().min(1).optional(),
      },
    },
    async (args) =>
      run(contract.notify, {
        body: definedOnly({ channel: 'speakers' as const, ...args, callerChatId: caller.chatId }),
      }),
  );

  server.registerTool(
    'patch_ask_human',
    {
      _meta: {
        blurb:
          'Posts a to-do list card for things only the user can do. Kept for older instructions.',
      },
      description:
        "Same as a 'todo' card in patch_decide; kept for older instructions. task is the card's title and items its lines (without items, task is the one line); why is its context. done:true withdraws your open todo cards.",
      inputSchema: {
        task: z.string().min(1).optional(),
        items: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('The separate things the user must do, one line each.'),
        done: z.boolean().optional(),
        why: z.string().min(1).optional(),
        until: z.string().optional().describe('No longer supported: use patch_wake_me.'),
      },
    },
    async ({ task, items, why, until, done }) => {
      if (until !== undefined) {
        throw new Error('patch_ask_human: until is no longer supported; use patch_wake_me');
      }
      const body = { callerChatId: caller.chatId };
      if (done === true) {
        if (task !== undefined || items !== undefined || why !== undefined) {
          throw new Error('patch_ask_human: done:true takes no task, items or why');
        }
        const { decisions } = await call(contract.decisions, { body });
        const open = decisions.filter((d) => d.kind === 'todo' && d.status === 'open');
        return run(contract.decisions, { body: { ...body, withdraw: open.map((d) => d.id) } });
      }
      if (task === undefined) throw new Error('patch_ask_human: task is required');
      const card = {
        kind: 'todo' as const,
        title: items ? task : 'Needs you',
        items: items ?? [task],
        ...(why !== undefined ? { context: why } : {}),
      };
      return run(contract.decide, { body: { ...body, cards: [card] } });
    },
  );

  server.registerTool(
    'patch_report',
    {
      _meta: {
        blurb:
          'Hands the user a report to read on its own, brings this chat back into view and notifies them.',
      },
      description:
        "Hand the user a finished piece of work to read on its own: the morning email digest, what the overnight bug hunt found, the week's listings. The report is kept apart from this chat's working: it shows in the user's Inbox and as this chat's Triage card until they are done with it, and is drawn as one block at this point in the transcript. The same call brings this chat back into view (out of Hidden/Archived) and sends a notification that opens the report — you do NOT need patch_notify as well. Hold a high bar: the user may have twenty jobs finish overnight and wants the one or two that actually matter; a job that did what it always does and found nothing unusual should report NOTHING and stay hidden. title is the finding itself, one line ('3 emails need a reply today', 'the backup has been failing since Tuesday'), never a description of the run ('email check complete'). body is markdown written to be read with nothing else on screen: what the user needs to know or do, short lists, no account of how you got there, no tool output, no questions (ask with patch_decide). Returns { id }.",
      inputSchema: {
        title: z.string().min(1).max(120),
        body: z.string().min(1).max(8000),
      },
    },
    async ({ title, body }) =>
      run(contract.report, { body: { title, body, callerChatId: caller.chatId } }),
  );
}
