import { z } from 'zod';
import { AppPostBody } from '../app-items.js';
import { isOpenableLink } from '../chatLink.js';
import { PhoneMediaCommand } from '../events.js';
import { route } from './route.js';

const NOTIFY_MESSAGE_MAX = 4096;
const NOTIFY_QUICK_REPLY_MAX = 40;

const EndCallBody = z
  .object({
    /** When omitted, the calling chat's call is ended. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
  })
  .strict();

const SwitchCallBody = z
  .object({
    /** The chat to move the call to, by name or id. */
    chat: z.string().min(1),
    /** The chat the call is on now; defaults to the calling chat. */
    chatId: z.string().min(1).optional(),
    /** Told to the chat the call arrives in, as a note from the chat it left (spec/07 § Switching a call's chat). */
    message: z.string().min(1).optional(),
  })
  .strict();

const PlayAudioBody = z
  .object({
    /** A path on the calling chat's host, or an http(s) URL. */
    source: z.string().min(1),
    /** When omitted, the calling chat's call. */
    chatId: z.string().min(1).optional(),
  })
  .strict();

/** `patch_report` (spec/09 § `patch_report`): a finished piece of work for the user to read on its own. */
export const REPORT_TITLE_MAX = 120;
export const REPORT_BODY_MAX = 8000;
const ReportBody = z
  .object({
    title: z.string().trim().min(1).max(REPORT_TITLE_MAX),
    body: z.string().trim().min(1).max(REPORT_BODY_MAX),
  })
  .strict();

const PhoneBody = z.object({ command: PhoneMediaCommand }).strict();

const NotifyBody = z
  .object({
    // Absent for an ordinary notify: the server routes by where the user is. Still accepted from
    // `patch_speak` and the special threads, which name an act rather than choosing a delivery.
    channel: z.enum(['push', 'desktop', 'speakers']).optional(),
    // Capped up front: the fanout is fire-and-forget, so an over-length message would otherwise be
    // dropped server-side where the caller never sees it.
    message: z
      .string()
      .min(1)
      .max(
        NOTIFY_MESSAGE_MAX,
        `message exceeds the ${NOTIFY_MESSAGE_MAX}-character limit; split or shorten it`,
      ),
    priority: z.enum(['silent', 'normal', 'urgent']).optional(),
    deviceId: z.string().min(1).optional(),
    deepLink: z
      .string()
      .max(2048)
      .refine(
        isOpenableLink,
        "deepLink must be an https:// or patch:// link; to open an app, use the app's https link",
      )
      .optional(),
    quickReplies: z.array(z.string().min(1).max(NOTIFY_QUICK_REPLY_MAX)).max(2).optional(),
    /** Short line read aloud with an urgent notification; refused at any other priority. */
    spoken: z.string().min(1).max(200).optional(),
  })
  .strict();

const CallBody = z
  .object({
    /** When omitted, the calling chat is the call target. */
    chatId: z.string().min(1).optional(),
    /** Why the agent is calling: the ring shows it and the call opens with it. */
    message: z.string().trim().min(1),
    /** Accepted for older callers; voice devices are not rung for calls. */
    deviceId: z.string().min(1).optional(),
  })
  .strict();

const alert = z.object({
  ok: z.boolean(),
  snoozed: z.boolean().optional(),
  note: z.string().optional(),
});

export const notify = route({
  method: 'POST',
  path: '/internal/notify',
  body: NotifyBody,
  result: alert,
});

export const phone = route({
  method: 'POST',
  path: '/internal/phone',
  body: PhoneBody,
  result: z.object({ ok: z.boolean(), note: z.string() }),
});

export const report = route({
  method: 'POST',
  path: '/internal/report',
  body: ReportBody,
  result: z.object({ ok: z.boolean(), id: z.string() }),
});

export const appPost = route({
  method: 'POST',
  path: '/internal/app-post',
  body: AppPostBody,
  result: z.object({ ok: z.boolean(), id: z.string() }),
});

export const placeCall = route({
  method: 'POST',
  path: '/internal/call',
  body: CallBody,
  result: z.object({
    ok: z.boolean(),
    rang: z.boolean().optional(),
    message: z.string().optional(),
    spokenIntoOpenCall: z.boolean().optional(),
  }),
});

export const endCall = route({
  method: 'POST',
  path: '/internal/end_call',
  body: EndCallBody,
  result: z.object({ ok: z.boolean(), ended: z.boolean() }),
});

export const playCallAudio = route({
  method: 'POST',
  path: '/internal/play_call_audio',
  body: PlayAudioBody,
  result: z.object({
    ok: z.boolean(),
    /** False when no call is open on the chat, or the user spoke over the clip. */
    played: z.boolean(),
    note: z.string().optional(),
  }),
});

export const switchCall = route({
  method: 'POST',
  path: '/internal/switch_call',
  body: SwitchCallBody,
  result: z.object({
    ok: z.boolean(),
    moved: z.boolean(),
    chatId: z.string().optional(),
    name: z.string().optional(),
  }),
});
