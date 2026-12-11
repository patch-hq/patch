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

const EndCallBody = z
  .object({
    /** When omitted, the calling chat's call is ended. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// The notify fanout is fire-and-forget (the host emits the wire event and
// returns before the server attempts delivery), so an over-length message
// would otherwise be silently dropped server-side with only an
// undelivered.jsonl trace the caller never sees (C3-d2). Enforce a cap
// UP-FRONT here so the caller gets an actionable 4xx instead — desktop/push
// notification bodies this long are never useful anyway.
const NOTIFY_MESSAGE_MAX = 4096;
/** A quick-reply button's text — short enough to read on a notification. */
const NOTIFY_QUICK_REPLY_MAX = 40;

const AskHumanDoneBody = z.object({ callerChatId: z.string().min(1) }).strict();

const AskHumanBody = z
  .object({
    task: z.string().min(1),
    why: z.string().min(1).optional(),
    resumeAt: z.number().int().positive().optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

const SurfaceBody = z
  .object({
    summary: z.string().min(1).max(200),
    callerChatId: z.string().min(1),
  })
  .strict();

const PhoneBody = z.object({ callerChatId: z.string().min(1), command: PhoneCommand }).strict();

const NotifyBody = z
  .object({
    // Absent for an ordinary notify: the agent says what and how much, and the
    // server routes it by where the user actually is. Still accepted from
    // `patch_speak` and the special threads, which are naming an act ("say this
    // out loud") rather than choosing a delivery.
    channel: z.enum(['push', 'desktop', 'speakers']).optional(),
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
    /**
     * spec/09 § Notification actions, spec/06 § `patch_notify` — up to 2 short
     * strings, each rendered as a button on the notification that sends that
     * text as the user's reply when tapped.
     */
    quickReplies: z.array(z.string().min(1).max(NOTIFY_QUICK_REPLY_MAX)).max(2).optional(),
    /** Short line read aloud with an urgent notification; refused at any other priority. */
    spoken: z.string().min(1).max(200).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

const CallBody = z
  .object({
    /** When omitted, the calling chat is the call target. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    /** Accepted for older callers; voice devices are not rung for calls. */
    deviceId: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

/**
 * Returned to an agent that alerts the user from a snoozed chat. The alert WAS
 * delivered; this is how the chat learns it is snoozed, so it keeps alerting for
 * anything the user needs to see rather than assuming they are reading along.
 */
const DELIVERED_WHILE_SNOOZED = {
  ok: true,
  snoozed: true,
  note: 'This chat is snoozed: the user is not watching its output until it is unsnoozed. Alert them with patch_notify for anything they need to see.',
} as const;

function isSnoozedNow(state: { snoozedUntil: number | null } | undefined): boolean {
  return state?.snoozedUntil != null && state.snoozedUntil > Date.now();
}

export function registerVoice(app: FastifyInstance, kit: RouteKit, deps: VoiceDeps): void {
  const { daemon, emitWire } = deps;
  const { limit, toolLog } = kit;
  // patch_notify.
  app.post('/internal/notify', async (req) => {
    const start = Date.now();
    const input = parse(NotifyBody, req.body);
    const { channel, message, priority, deviceId, deepLink, quickReplies, spoken, callerChatId } =
      input;
    if (spoken !== undefined && priority !== 'urgent') {
      throw refuse(400, 'invalid_input', "spoken is only read out with importance 'urgent'");
    }
    limit(`notify:${callerChatId}`, { tool: 'patch_notify', callerChatId });
    if (!daemon.chatState.has(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    // A notification takes its chat out of Archived only (spec/04 § Current
    // status). It never unhides: Hidden is the user's call.
    daemon.lifecycle.unarchiveForNotify(callerChatId);
    // An urgent notification is the agent saying the user must see this now, so
    // it ends the snooze (spec/04 § Snooze); every other level leaves it be.
    if (priority === 'urgent' && isSnoozedNow(daemon.chatState.get(callerChatId))) {
      await daemon.snooze.set(callerChatId, null, { byAgent: true });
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
    // A speakers notify needs nothing more here: the server speaks it on a
    // connected voice device, or pushes it (spec/09 § speakers, spec/16).
    toolLog({ tool: 'patch_notify', callerChatId, durationMs: Date.now() - start, ok: true });
    // A snoozed chat's own alerts still get through (spec/09 § Snoozed chats);
    // tell it it is snoozed.
    if (isSnoozedNow(daemon.chatState.get(callerChatId))) return DELIVERED_WHILE_SNOOZED;
    return { ok: true };
  });

  // patch_phone (experimental): control the linked phone from a chat.
  app.post('/internal/phone', async (req) => {
    if (!deps.experimentalPhoneControl()) {
      throw refuse(
        403,
        'experimental_off',
        'patch_phone is experimental: turn on Settings → Experimental features → Phone control first',
      );
    }
    const input = parse(PhoneBody, req.body);
    const { callerChatId, command } = input;
    if (!daemon.chatState.has(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    emitWire({ type: 'phone.control', chatId: callerChatId, command });
    return { ok: true, note: 'sent to the phone; delivery is not confirmed' };
  });

  // patch_ask_human. The escalation that permissions and questions do not
  // cover: the agent is blocked until a person does something in the physical
  // world -- grant a permission macOS will only take by hand, plug a cable in,
  // put the bins out. It is not a decision to make and not a tool to approve,
  // so neither existing path fits, and without this an agent in that position
  // can only write into a chat nobody is looking at.
  app.post('/internal/ask_human', async (req) => {
    const start = Date.now();
    const input = parse(AskHumanBody, req.body);
    const { task, why, resumeAt, callerChatId } = input;
    limit(`ask_human:${callerChatId}`, { tool: 'patch_ask_human', callerChatId });
    const state = daemon.chatState.get(callerChatId);
    if (!state) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    // Blocked on a person is the definition of "cannot stay hidden" — and it is
    // the same fact about the chat as an unanswered question, so it is recorded
    // as one. `declareStatus` persists it and un-archives; the task text becomes
    // the line the row shows, which is why it is written as an instruction the
    // user could follow without opening the chat.
    //
    // This used to un-archive and nothing else, so the task existed only inside
    // a notification that had already gone. Miss the push and the chat read as
    // idle like every other — the one chat in a month that genuinely needed a
    // person, indistinguishable from the ones that merely finished.
    await daemon.lifecycle.declareStatus(callerChatId, 'question', task);
    // An armed goal waits too, rather than being judged impossible meanwhile.
    daemon.goals.holdForUser(callerChatId, resumeAt);
    emitWire({
      type: 'notify',
      chatId: callerChatId,
      // No channel: the server routes it (the computer and the phone both
      // for an ask).
      kind: 'ask',
      message: `${state.name ?? 'A chat'} needs you to: ${task}${why ? ` (${why})` : ''}`,
      priority: 'normal',
    });
    app.log.info({ chatId: callerChatId, task, why }, 'patch_ask_human: blocked on the user');
    toolLog({ tool: 'patch_ask_human', callerChatId, durationMs: Date.now() - start, ok: true });
    if (isSnoozedNow(state)) return DELIVERED_WHILE_SNOOZED;
    return { ok: true };
  });

  // patch_ask_human with done:true. The agent can see the action it asked for
  // has happened, so it clears its own ask: same effect as the user's Done,
  // minus the "user says they have done this" turn (the agent is the one running).
  app.post('/internal/ask_human_done', async (req) => {
    const start = Date.now();
    const input = parse(AskHumanDoneBody, req.body);
    const { callerChatId } = input;
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    try {
      await daemon.lifecycle.resolveAsk(callerChatId, 'agent');
    } catch (e) {
      throw refuse(409, 'no_pending_ask', (e as Error).message);
    }
    toolLog({ tool: 'patch_ask_human', callerChatId, durationMs: Date.now() - start, ok: true });
    return { ok: true };
  });

  // patch_surface. The third way into the sidebar, and the ONLY one an agent
  // elects for itself: a permission is a request the platform is holding and a
  // question is the chat being stuck, but a surface is a judgement — "of the
  // twenty things that ran overnight, this is one of the ones worth your
  // morning". Nothing is blocked and nothing is asked; the chat stops being
  // hidden, carries a line saying why, and tells the user with a push.
  //
  // It used to be silent, which meant an agent bringing a chat back had to
  // remember a second call (patch_notify) or the user never found out.
  app.post('/internal/surface', async (req) => {
    const start = Date.now();
    const input = parse(SurfaceBody, req.body);
    const { summary, callerChatId } = input;
    limit(`report:${callerChatId}`, { tool: 'patch_surface', callerChatId });
    if (!daemon.chatState.has(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    const state = daemon.chatState.get(callerChatId);
    await daemon.lifecycle.declareStatus(callerChatId, 'report', summary);
    emitWire({
      type: 'notify',
      chatId: callerChatId,
      // No channel: a toast at the computer, a push away from it.
      message: `${state?.name ?? 'A chat'}: ${summary}`,
      priority: 'normal',
    });
    app.log.info({ chatId: callerChatId, summary }, 'patch_surface: worth the user seeing');
    toolLog({ tool: 'patch_surface', callerChatId, durationMs: Date.now() - start, ok: true });
    return { ok: true };
  });

  // patch_call.
  app.post('/internal/call', async (req) => {
    const start = Date.now();
    const input = parse(CallBody, req.body);
    const { callerChatId } = input;
    const targetChatId = input.chatId ?? callerChatId;
    limit(`call:${callerChatId}`, { tool: 'patch_call', callerChatId, targetChatId });
    if (!daemon.chatState.has(targetChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${targetChatId}`);
    }
    // spec/07 § Agent-initiated voice — the user has turned agent calls off:
    // nothing rings, nothing is spoken, and the agent is told why.
    if (!deps.agentsCanCall()) {
      toolLog({
        tool: 'patch_call',
        callerChatId,
        targetChatId,
        durationMs: Date.now() - start,
        ok: true,
        err: 'calls_off',
      });
      return {
        ok: true,
        rang: false,
        message:
          'The user has turned off agent calls (Settings → Voice calls), so nothing rang. Reach them another way if it matters.',
      };
    }
    // spec/07 § Agent-initiated voice: a session already open takes the message
    // as speech at the next pause — ringing a surface the user is demonstrably
    // already on would be the wrong doorbell. This is also the ONLY way a quiet
    // hands-free session ever speaks (spec/07 § Session modes).
    const spokenIntoOpenCall =
      input.message !== undefined && input.message.trim() !== ''
        ? deps.interruptOpenCall(input.message)
        : false;
    if (!spokenIntoOpenCall) {
      emitWire({
        type: 'patch.call',
        chatId: targetChatId,
        ...(input.message !== undefined ? { message: input.message } : {}),
      });
    }
    toolLog({
      tool: 'patch_call',
      callerChatId,
      targetChatId,
      durationMs: Date.now() - start,
      ok: true,
    });
    return { ok: true, spokenIntoOpenCall };
  });

  // patch_end_call.
  app.post('/internal/end_call', async (req) => {
    const start = Date.now();
    const input = parse(EndCallBody, req.body);
    const { callerChatId } = input;
    const targetChatId = input.chatId ?? callerChatId;
    const ended = await deps.endOpenCall(targetChatId, input.message);
    toolLog({
      tool: 'patch_end_call',
      callerChatId,
      targetChatId,
      durationMs: Date.now() - start,
      ok: true,
    });
    return { ok: true, ended };
  });
}
