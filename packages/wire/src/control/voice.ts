import { z } from 'zod';
import { PhoneCommand } from '../events.js';
import { route } from './route.js';

const NOTIFY_MESSAGE_MAX = 4096;
const NOTIFY_QUICK_REPLY_MAX = 40;

// Last in every body, so a missing field is reported in the order the callers have always seen.
const caller = { callerChatId: z.string().min(1) };
const CallerBody = z.object(caller).strict();

const EndCallBody = z
  .object({
    /** When omitted, the calling chat's call is ended. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    ...caller,
  })
  .strict();

const SwitchCallBody = z
  .object({
    /** The chat to move the call to, by name or id. */
    chat: z.string().min(1),
    /** The chat the call is on now; defaults to the calling chat. */
    chatId: z.string().min(1).optional(),
    /** Told to the chat the call arrives in, as the user's own note (spec/07 § Switching a call's chat). */
    message: z.string().min(1).optional(),
    ...caller,
  })
  .strict();

const PlayAudioBody = z
  .object({
    /** A path on the calling chat's host, or an http(s) URL. */
    source: z.string().min(1),
    /** When omitted, the calling chat's call. */
    chatId: z.string().min(1).optional(),
    ...caller,
  })
  .strict();

const AskHumanBody = z
  .object({
    task: z.string().min(1),
    why: z.string().min(1).optional(),
    resumeAt: z.number().int().positive().optional(),
    items: z.array(z.string().min(1)).max(20).optional(),
    ...caller,
  })
  .strict();

/** `patch_report` (spec/09 § `patch_report`): a finished piece of work for the user to read on its own. */
export const REPORT_TITLE_MAX = 120;
export const REPORT_BODY_MAX = 8000;
const ReportBody = z
  .object({
    title: z.string().trim().min(1).max(REPORT_TITLE_MAX),
    body: z.string().trim().min(1).max(REPORT_BODY_MAX),
    ...caller,
  })
  .strict();

const PhoneBody = z.object({ ...caller, command: PhoneCommand }).strict();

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
    deepLink: z.string().min(1).max(2048).optional(),
    quickReplies: z.array(z.string().min(1).max(NOTIFY_QUICK_REPLY_MAX)).max(2).optional(),
    /** Short line read aloud with an urgent notification; refused at any other priority. */
    spoken: z.string().min(1).max(200).optional(),
    ...caller,
  })
  .strict();

const CallBody = z
  .object({
    /** When omitted, the calling chat is the call target. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    /** Accepted for older callers; voice devices are not rung for calls. */
    deviceId: z.string().min(1).optional(),
    ...caller,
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

export const askHuman = route({
  method: 'POST',
  path: '/internal/ask_human',
  body: AskHumanBody,
  result: alert,
});

export const askHumanDone = route({
  method: 'POST',
  path: '/internal/ask_human_done',
  body: CallerBody,
  result: z.object({ ok: z.boolean() }),
});

export const report = route({
  method: 'POST',
  path: '/internal/report',
  body: ReportBody,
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
