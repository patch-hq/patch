import type { FastifyInstance } from 'fastify';
import type { WireEvent } from '@patch/wire';
import type { Daemon } from '../chatRunner.js';
import { goalOpen } from '../chat/goalSet.js';
import {
  askHuman,
  askHumanDone,
  placeCall,
  endCall,
  switchCall,
  playCallAudio,
  notify,
  phone,
  report,
} from '@patch/wire/control';
import type { ServerApiRpc } from '../accountsClient.js';
import { Refusal, linkFailure, refuse } from './errors.js';
import type { RouteKit } from './kit.js';
import type { MoveCallOutcome } from '../audio/chatVoice.js';
import { ClipSourceError, loadClip } from '../audio/clipSource.js';
import type { ClipOutcome } from '../audio/server.js';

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
  /** Backs `patch_play_audio`: play 24 kHz mono PCM into the open app call on a chat once its voice has spoken what is queued. */
  playCallClip: (chatId: string, pcm24: Int16Array) => Promise<ClipOutcome>;
  /** Backs `patch_switch_call`: move the open app call on a chat to another chat. */
  switchOpenCall: (fromChatId: string, chat: string, message?: string) => Promise<MoveCallOutcome>;
  /** One REST call to the server over the link: `patch_report` keeps its report there. */
  serverApi: ServerApiRpc;
}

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
  const { limit } = kit;

  const chatOrRefuse = (chatId: string) => {
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return state;
  };

  kit.route(app, notify, async ({ body }) => {
    const { channel, message, priority, deviceId, deepLink, quickReplies, spoken, callerChatId } =
      body;
    if (spoken !== undefined && priority !== 'urgent') {
      throw refuse(400, 'invalid_input', "spoken is only read out with importance 'urgent'");
    }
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

  kit.route(
    app,
    phone,
    async ({ body: { callerChatId, command } }) => {
      chatOrRefuse(callerChatId);
      emitWire({ type: 'phone.control', chatId: callerChatId, command });
      return { ok: true, note: 'sent to the phone; delivery is not confirmed' };
    },
    () => {
      if (!deps.experimentalPhoneControl()) {
        throw refuse(
          403,
          'experimental_off',
          'patch_phone is experimental: turn on Settings → Experimental features → Phone control first',
        );
      }
    },
  );

  // Blocked until a person does something in the physical world. Recorded as a `question` status so
  // the chat stays visible after the notification has gone; the task is worded as an instruction
  // the user can follow without opening the chat.
  kit.route(app, askHuman, async ({ body: { task, why, resumeAt, items, callerChatId } }) => {
    limit(`ask_human:${callerChatId}`);
    const state = chatOrRefuse(callerChatId);
    await daemon.lifecycle.declareStatus(callerChatId, 'question', task, items);
    // An open goal waits for the time the blocker clears by itself, rather than being judged meanwhile.
    if (resumeAt !== undefined && goalOpen(state.goalSet)) {
      daemon.wakes.schedule(callerChatId, {
        message: 'The time you were waiting for has passed. Carry on.',
        at: new Date(resumeAt).toISOString(),
        ownedByGoal: true,
      });
    }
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

  // The agent saw the action happen, so it clears its own ask: the user's Done without the turn.
  kit.route(app, askHumanDone, async ({ body: { callerChatId } }) => {
    chatOrRefuse(callerChatId);
    try {
      await daemon.lifecycle.resolveAsk(callerChatId, 'agent');
    } catch (e) {
      throw refuse(409, 'no_pending_ask', e);
    }
    return { ok: true };
  });

  // The one way into the sidebar an agent elects for itself (spec/09 § `patch_report`): a report
  // worth the user's morning, not a blocked request or a question. The server keeps the report
  // first; nothing else happens if it cannot.
  kit.route(app, report, async ({ body: { title, body, callerChatId } }) => {
    limit(`report:${callerChatId}`);
    const state = chatOrRefuse(callerChatId);
    let ans;
    try {
      ans = await deps.serverApi({
        method: 'POST',
        path: '/api/reports/agent',
        body: { chatId: callerChatId, title, body },
      });
    } catch (err) {
      throw linkFailure(err, 502);
    }
    const kept = ans.body as { id?: string; error?: string } | undefined;
    if (ans.status >= 400 || typeof kept?.id !== 'string') {
      throw new Refusal(ans.status >= 400 && ans.status < 500 ? 400 : 502, {
        error: 'report_refused',
        message: kept?.error ?? `server answered ${ans.status}`,
      });
    }
    // Kept means delivered: the push goes now, and a failure past this point is logged rather
    // than refused, since a refusal would have the agent send the same report again.
    emitWire({
      type: 'notify',
      chatId: callerChatId,
      message: `${state.name ?? 'A chat'}: ${title}`,
      priority: 'normal',
      kind: 'report',
      reportId: kept.id,
    });
    try {
      await daemon.lifecycle.declareStatus(callerChatId, 'report', title);
    } catch (err) {
      app.log.error(
        { err, chatId: callerChatId, reportId: kept.id },
        'patch_report: kept and pushed, but the chat row could not show it',
      );
    }
    app.log.info({ chatId: callerChatId, reportId: kept.id, title }, 'patch_report: kept');
    return { ok: true, id: kept.id };
  });

  kit.route(app, placeCall, async ({ body: { callerChatId, chatId, message } }) => {
    const targetChatId = chatId ?? callerChatId;
    limit(`call:${callerChatId}`);
    chatOrRefuse(targetChatId);
    if (!deps.agentsCanCall()) {
      return {
        ok: true,
        rang: false,
        message:
          'The user has turned off agent calls (Settings → Voice calls), so nothing rang. Reach them another way if it matters, and if being able to ring them would help with what they asked, offer to turn calls on with patch_offer_feature({ feature: "agentCalls", reason }).',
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

  kit.route(app, endCall, async ({ body: { callerChatId, chatId, message } }) => {
    const targetChatId = chatId ?? callerChatId;
    return {
      ok: true,
      ended: await deps.endOpenCall(targetChatId, message),
    };
  });

  kit.route(app, playCallAudio, async ({ body: { callerChatId, chatId, source } }) => {
    limit(`play-audio:${callerChatId}`);
    const pcm = await loadClip(source).catch((err: Error) => {
      throw refuse(
        400,
        'audio_unreadable',
        err instanceof ClipSourceError ? err.message : `could not read ${source}: ${err.message}`,
      );
    });
    const outcome = await deps.playCallClip(chatId ?? callerChatId, pcm).catch((err: Error) => {
      throw refuse(409, 'audio_refused', err.message);
    });
    return {
      ok: true,
      played: outcome === 'played',
      ...(outcome === 'no_call' ? { note: 'No voice call is open on this chat.' } : {}),
      ...(outcome === 'cut_off'
        ? { note: 'The user spoke over the clip, or the call ended.' }
        : {}),
    };
  });

  kit.route(app, switchCall, async ({ body: { callerChatId, chatId, chat, message } }) => {
    const moved = await deps.switchOpenCall(chatId ?? callerChatId, chat, message);
    if (!moved.open) return { ok: true, moved: false };
    if (!moved.outcome.ok) throw refuse(409, 'switch_refused', moved.outcome.message);
    return { ok: true, moved: true, chatId: moved.outcome.chatId, name: moved.outcome.name };
  });
}
