import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PhoneCommand } from '@patch/wire';
import type { WireEvent } from '@patch/wire';
import type { Daemon } from '../chatRunner.js';
import { parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface VoiceDeps {
  daemon: Daemon;
  emitWire: (event: WireEvent) => void;
  /** Whether Settings → Experimental features is on (gates patch_phone). */
  experimentalPhoneControl: () => boolean;
  /** Agents can call you (Settings → Voice calls), from the last settings snapshot. Off: `patch_call` rings nothing and says so. */
  agentsCanCall: () => boolean;
  /** Speak a `patch_call` message into an app voice call that is already open, returning false when none is (spec/07 § Agent-initiated voice). */
  interruptOpenCall: (text: string) => boolean;
  /** Backs `patch_end_call`: hang up the open app call on a chat. */
  endOpenCall: (chatId: string, goodbye?: string) => Promise<boolean>;
}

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

const AskHumanBody = z
  .object({
    task: z.string().min(1),
    why: z.string().min(1).optional(),
    resumeAt: z.number().int().positive().optional(),
    ...caller,
  })
  .strict();

const SurfaceBody = z.object({ summary: z.string().min(1).max(200), ...caller }).strict();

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

/** Alerting from a snoozed chat is delivered; this tells the chat it is snoozed so it keeps alerting for what the user must see. */
const DELIVERED_WHILE_SNOOZED = {
  ok: true,
  snoozed: true,
  note: 'This chat is snoozed: the user is not watching its output until it is unsnoozed. Alert them with patch_notify for anything they need to see.',
} as const;

type SnoozeState = { snoozedUntil: number | null } | undefined;

const isSnoozedNow = (state: SnoozeState): boolean =>
  state?.snoozedUntil != null && state.snoozedUntil > Date.now();

const alertAnswer = (state: SnoozeState) =>
  isSnoozedNow(state) ? DELIVERED_WHILE_SNOOZED : { ok: true };

export function registerVoice(app: FastifyInstance, kit: RouteKit, deps: VoiceDeps): void {
  const { daemon, emitWire } = deps;
  const { limit, logged } = kit;

  const chatOrRefuse = (chatId: string) => {
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return state;
  };

  app.post('/internal/notify', async (req) => {
    const { channel, message, priority, deviceId, deepLink, quickReplies, spoken, callerChatId } =
      parse(NotifyBody, req.body);
    if (spoken !== undefined && priority !== 'urgent') {
      throw refuse(400, 'invalid_input', "spoken is only read out with importance 'urgent'");
    }
    return logged({ tool: 'patch_notify', callerChatId }, async () => {
      limit(`notify:${callerChatId}`);
      chatOrRefuse(callerChatId);
      // A notification takes its chat out of Archived only; Hidden is the user's call.
      daemon.lifecycle.unarchiveForNotify(callerChatId);
      // Urgent means the user must see this now: a snoozed chat shows as needing them and keeps its snooze.
      if (priority === 'urgent' && isSnoozedNow(daemon.chatState.get(callerChatId))) {
        await daemon.lifecycle.declareStatus(callerChatId, 'report', message);
      }
      emitWire({
        type: 'notify',
        chatId: callerChatId,
        ...(channel !== undefined ? { channel } : {}),
        message,
        ...(priority !== undefined ? { priority } : {}),
        ...(deviceId !== undefined ? { deviceId } : {}),
        ...(deepLink !== undefined ? { deepLink } : {}),
        ...(quickReplies !== undefined && quickReplies.length > 0
          ? { actions: { kind: 'message' as const, quickReplies } }
          : {}),
        ...(spoken !== undefined ? { spoken } : {}),
      });
      return alertAnswer(daemon.chatState.get(callerChatId));
    });
  });

  app.post('/internal/phone', async (req) => {
    if (!deps.experimentalPhoneControl()) {
      throw refuse(
        403,
        'experimental_off',
        'patch_phone is experimental: turn on Settings → Experimental features → Phone control first',
      );
    }
    const { callerChatId, command } = parse(PhoneBody, req.body);
    chatOrRefuse(callerChatId);
    emitWire({ type: 'phone.control', chatId: callerChatId, command });
    return { ok: true, note: 'sent to the phone; delivery is not confirmed' };
  });

  // Blocked until a person does something in the physical world. Recorded as a `question` status so
  // the chat stays visible after the notification has gone; the task is worded as an instruction
  // the user can follow without opening the chat.
  app.post('/internal/ask_human', async (req) => {
    const { task, why, resumeAt, callerChatId } = parse(AskHumanBody, req.body);
    return logged({ tool: 'patch_ask_human', callerChatId }, async () => {
      limit(`ask_human:${callerChatId}`);
      const state = chatOrRefuse(callerChatId);
      await daemon.lifecycle.declareStatus(callerChatId, 'question', task);
      daemon.goals.holdForUser(callerChatId, resumeAt);
      emitWire({
        type: 'notify',
        chatId: callerChatId,
        kind: 'ask',
        message: `${state.name ?? 'A chat'} needs you to: ${task}${why ? ` (${why})` : ''}`,
        priority: 'normal',
      });
      app.log.info({ chatId: callerChatId, task, why }, 'patch_ask_human: blocked on the user');
      return alertAnswer(state);
    });
  });

  // The agent saw the action happen, so it clears its own ask: the user's Done without the turn.
  app.post('/internal/ask_human_done', async (req) => {
    const { callerChatId } = parse(CallerBody, req.body);
    return logged({ tool: 'patch_ask_human', callerChatId }, async () => {
      chatOrRefuse(callerChatId);
      try {
        await daemon.lifecycle.resolveAsk(callerChatId, 'agent');
      } catch (e) {
        throw refuse(409, 'no_pending_ask', e);
      }
      return { ok: true };
    });
  });

  // The one way into the sidebar an agent elects for itself: a judgement that this is worth the
  // user's morning, not a blocked request or a question.
  app.post('/internal/surface', async (req) => {
    const { summary, callerChatId } = parse(SurfaceBody, req.body);
    return logged({ tool: 'patch_surface', callerChatId }, async () => {
      limit(`report:${callerChatId}`);
      const state = chatOrRefuse(callerChatId);
      await daemon.lifecycle.declareStatus(callerChatId, 'report', summary);
      emitWire({
        type: 'notify',
        chatId: callerChatId,
        message: `${state.name ?? 'A chat'}: ${summary}`,
        priority: 'normal',
      });
      app.log.info({ chatId: callerChatId, summary }, 'patch_surface: worth the user seeing');
      return { ok: true };
    });
  });

  app.post('/internal/call', async (req) => {
    const { callerChatId, chatId, message } = parse(CallBody, req.body);
    const targetChatId = chatId ?? callerChatId;
    return logged({ tool: 'patch_call', callerChatId, targetChatId }, () => {
      limit(`call:${callerChatId}`);
      chatOrRefuse(targetChatId);
      if (!deps.agentsCanCall()) {
        return {
          ok: true,
          rang: false,
          message:
            'The user has turned off agent calls (Settings → Voice calls), so nothing rang. Reach them another way if it matters.',
        };
      }
      // A session already open takes the message as speech at the next pause: ringing a surface the
      // user is already on would be the wrong doorbell, and it is the only way a quiet hands-free
      // session ever speaks.
      const spokenIntoOpenCall =
        message !== undefined && message.trim() !== '' ? deps.interruptOpenCall(message) : false;
      if (!spokenIntoOpenCall) {
        emitWire({
          type: 'patch.call',
          chatId: targetChatId,
          ...(message !== undefined ? { message } : {}),
        });
      }
      return { ok: true, spokenIntoOpenCall };
    });
  });

  app.post('/internal/end_call', async (req) => {
    const { callerChatId, chatId, message } = parse(EndCallBody, req.body);
    const targetChatId = chatId ?? callerChatId;
    return logged({ tool: 'patch_end_call', callerChatId, targetChatId }, async () => ({
      ok: true,
      ended: await deps.endOpenCall(targetChatId, message),
    }));
  });
}
