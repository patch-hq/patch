import { z } from 'zod';
import { PhoneCommand } from '@patch/wire';
import * as contract from '@patch/wire/control';
import { definedOnly, isoToMs, type ToolCtx } from './ctx.js';

export function registerReach(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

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
        blurb: 'Says the agent is blocked until the user does something themselves, in the world.',
      },
      description:
        "Say you are BLOCKED until the user does something themselves, in the world: grant a permission the OS will only take by hand, plug something in, sign a form, take a photo. Not for a decision (ask a question) and not for approving a tool (that already prompts) — this is for work only they can do. It pushes to their phone, pulls this chat out of Hidden (or Archived), and leaves the task ON the chat's row until they act on it — so a hidden job cannot sit blocked where nobody is looking, and a missed notification does not lose the request. Say the task as an instruction they could follow without reading the chat ('grant Screen Recording to Foreman Observer in System Settings'), and put the consequence in `why` ('until then I am judging your day from window titles alone'). If this chat has a goal, the goal goes to needs-you (not judged impossible) until they reply, and `until` schedules a goal-owned wake for when it resumes. Having called it, decide for yourself whether to wait or carry on with what is still possible. If the result says snoozed:true the chat is snoozed: the user is not watching it, and was still pushed. When you can see the action has happened (the user did it, or you checked), call it again with done:true and no task to clear the request: the chat's row stops waiting and, if it is snoozed, it drops back into its snooze.",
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
        return run(contract.askHumanDone, { body: { callerChatId: caller.chatId } });
      }
      if (task === undefined) throw new Error('patch_ask_human: task is required');
      const resumeAt =
        until === undefined
          ? undefined
          : isoToMs(until, 'patch_ask_human: until must be an ISO time');
      return run(contract.askHuman, {
        body: definedOnly({ task, callerChatId: caller.chatId, why, items, resumeAt }),
      });
    },
  );

  server.registerTool(
    'patch_surface',
    {
      _meta: {
        blurb:
          'Brings this chat back into view with a one-line finding on its row, and notifies the user.',
      },
      description:
        "Bring this chat back into the user's view and tell them, when nothing is blocked and nothing is asked. It takes the chat out of Hidden/Archived, puts one line on its row in the sidebar, and sends a notification — you do NOT need patch_notify as well. Hold a high bar: the user may have twenty jobs finish overnight and wants the one or two that actually matter. A job that did what it always does and found nothing unusual should say NOTHING and stay hidden. Write the summary as the finding itself ('the backup has been failing silently since Tuesday'), not as a description of the run ('backup check complete').",
      inputSchema: {
        summary: z.string().min(1).max(200),
      },
    },
    async ({ summary }) =>
      run(contract.surface, { body: { summary, callerChatId: caller.chatId } }),
  );
}
