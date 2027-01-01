import type { FastifyInstance } from 'fastify';
import { HOST_CALLER_ID, type WireEvent } from '@patch/wire';
import type { Daemon } from '../chatRunner.js';
import {
  placeCall,
  endCall,
  switchCall,
  playCallAudio,
  notify,
  phone,
  report,
  appPost,
} from '@patch/wire/control';
import type { ServerApiRpc } from '../accountsClient.js';
import type { Asking } from '../permission/asking.js';
import { chatVoice, onChat, phoneUse, speakUse } from '../permission/uses.js';
import { freely } from '../permission/work.js';
import { callerChat } from './caller.js';
import type { CrossChatDeps } from './crossChat.js';
import { Refusal, linkFailure, refuse, relayFailure } from './errors.js';
import { handingOut, reading } from './handOut.js';
import { asks, serverDecides, switchedOn, type RouteKit } from './kit.js';
import { ChatLookupError } from '../audio/chatLookup.js';
import type { MoveCallOutcome } from '../audio/chatVoice.js';
import { CLIP_FILE, decodeClip, fetchClip, isClipUrl } from '../audio/clipSource.js';
import { pinFile, readPinned } from '../chatFiles.js';
import { RemoteRelayError } from '../remote-relay.js';
import type { ClipOutcome } from '../audio/server.js';

export interface VoiceDeps {
  daemon: Daemon;
  emitWire: (event: WireEvent) => void;
  /** Whether Settings → Experimental features is on (gates patch_phone). */
  experimentalPhoneControl: () => boolean;
  /** Agents can call you (Settings → Voice calls), from the last settings snapshot. Off: `patch_call` rings nothing and says so. */
  agentsCanCall: () => boolean;
  /** Speak a `patch_call` message into an app voice call that is already open, on whichever host, returning false when none is (spec/07 § Agent-initiated voice). */
  interruptOpenCall: (
    chatId: string,
    text: string,
    callerChatId: string,
    asking: Asking,
  ) => Promise<boolean>;
  /** Backs `patch_end_call`: hang up the open app call on a chat. */
  endOpenCall: (
    chatId: string,
    goodbye: string | undefined,
    callerChatId: string,
    asking: Asking,
  ) => Promise<boolean>;
  /** Backs `patch_play_audio`: play 24 kHz mono PCM into the open app call on a chat once its voice has spoken what is queued. */
  playCallClip: (
    chatId: string,
    pcm24: Int16Array,
    callerChatId: string,
    asking: Asking,
  ) => Promise<ClipOutcome>;
  /** The id of the one chat a name or id means to a call on `fromChatId`; rejects with a `ChatLookupError` for none or several. */
  callChatNamed: (fromChatId: string, chat: string) => Promise<string>;
  /** Backs `patch_switch_call`: move the open app call on a chat to another chat. */
  switchOpenCall: (
    fromChatId: string,
    chat: string,
    message: string | undefined,
    callerChatId: string,
    asking: Asking,
  ) => Promise<MoveCallOutcome>;
  /** Every chat on the account, for ringing on behalf of one that is not here. */
  listAccountChats: CrossChatDeps['listAccountChats'];
  /** One REST call to the server over the link: `patch_report` keeps its report there. */
  serverApi: ServerApiRpc;
}

/** What a chat is told when it alerts from a snooze. */
const DELIVERED_WHILE_SNOOZED = {
  ok: true,
  snoozed: true,
  note: "This chat is snoozed: nothing you send reaches the user until it ends, patch_notify included. Don't resend or escalate. Cards stay on the chat for when they're back.",
} as const;

type SnoozeState = { snoozedUntil: number | null } | undefined;

const isSnoozedNow = (state: SnoozeState): boolean =>
  state?.snoozedUntil != null && state.snoozedUntil > Date.now();

const alertAnswer = (state: SnoozeState) =>
  isSnoozedNow(state) ? DELIVERED_WHILE_SNOOZED : { ok: true };

export function registerVoice(app: FastifyInstance, kit: RouteKit, deps: VoiceDeps): void {
  const { daemon, emitWire } = deps;
  const { fileRoots, toShow } = handingOut(daemon);

  const chatOrRefuse = (chatId: string) => {
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return state;
  };

  kit.route(
    app,
    notify,
    switchedOn(({ body, req }, restricted) => {
      const callerChatId = callerChat(req);
      const { channel, message, priority, deviceId, deepLink, quickReplies, spoken } = body;
      if (spoken !== undefined && priority !== 'urgent') {
        throw refuse(400, 'invalid_input', "spoken is only read out with importance 'urgent'");
      }
      chatOrRefuse(callerChatId);
      return {
        // A plain notification opens the chat. Speaking is heard in the house, by an open call too, and a link
        // leads wherever the run chose.
        own: channel !== 'speakers' && spoken === undefined && deepLink === undefined,
        ...(channel === 'speakers' || spoken !== undefined
          ? { use: speakUse(spoken ?? message) }
          : {}),
        run: async () => {
          // A notification takes its chat out of Archived only; Hidden is the user's call.
          daemon.lifecycle.unarchiveForNotify(callerChatId);
          // Urgent means the user must see this now: a snoozed chat shows as needing them and keeps its snooze.
          if (priority === 'urgent' && isSnoozedNow(daemon.chatState.get(callerChatId))) {
            await daemon.lifecycle.declareReport(callerChatId, message);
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
              ? {
                  actions: {
                    kind: 'message' as const,
                    ...(restricted ? { restrictedReplies: quickReplies } : { quickReplies }),
                  },
                }
              : {}),
            ...(spoken !== undefined ? { spoken } : {}),
          });
          return alertAnswer(daemon.chatState.get(callerChatId));
        },
      };
    }),
  );

  kit.route(
    app,
    phone,
    switchedOn(({ body: { command }, req }) => {
      if (!deps.experimentalPhoneControl()) {
        throw refuse(
          403,
          'experimental_off',
          'patch_phone is experimental: turn on Settings → Experimental features → Phone control first',
        );
      }
      const callerChatId = callerChat(req);
      chatOrRefuse(callerChatId);
      return {
        use: phoneUse(command.action),
        run: () => {
          emitWire({ type: 'phone.control', chatId: callerChatId, command });
          return { ok: true, note: 'sent to the phone; delivery is not confirmed' };
        },
      };
    }),
  );

  // The one way into the sidebar an agent elects for itself (spec/09 § `patch_report`): a report
  // worth the user's morning, not a blocked request or a question. The server keeps the report
  // first; nothing else happens if it cannot.
  kit.route(
    app,
    report,
    switchedOn(({ body: { title, body }, req }) => {
      const callerChatId = callerChat(req);
      const state = chatOrRefuse(callerChatId);
      return {
        run: async () => {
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
            await daemon.lifecycle.declareReport(callerChatId, title);
          } catch (err) {
            app.log.error(
              { err, chatId: callerChatId, reportId: kept.id },
              'patch_report: kept and pushed, but the chat row could not show it',
            );
          }
          app.log.info({ chatId: callerChatId, reportId: kept.id, title }, 'patch_report: kept');
          return { ok: true, id: kept.id };
        },
      };
    }),
  );

  // An agent's answer to an app that tied an item to this chat (spec/01 § App items).
  kit.route(
    app,
    appPost,
    switchedOn(({ body, req }) => {
      const callerChatId = callerChat(req);
      chatOrRefuse(callerChatId);
      return {
        // The server finds only items tied to the chat named here, which the agent does not name.
        own: true,
        run: async () => {
          let ans;
          try {
            ans = await deps.serverApi({
              method: 'POST',
              path: '/api/app-items/post',
              body: { ...body, chatId: callerChatId },
            });
          } catch (err) {
            throw linkFailure(err, 502);
          }
          const kept = ans.body as { id?: string; error?: string } | undefined;
          if (ans.status >= 400 || typeof kept?.id !== 'string') {
            throw new Refusal(ans.status >= 400 && ans.status < 500 ? 400 : 502, {
              error: 'post_refused',
              message: kept?.error ?? `server answered ${ans.status}`,
            });
          }
          return { ok: true, id: kept.id };
        },
      };
    }),
  );

  kit.route(
    app,
    placeCall,
    asks(async ({ body: { chatId, message }, req, attempt }) => {
      const callerChatId = callerChat(req);
      const targetChatId = chatId ?? callerChatId;
      if (targetChatId === callerChatId) chatOrRefuse(callerChatId);
      if (!deps.agentsCanCall()) {
        return freely(() => ({
          ok: true,
          rang: false,
          message:
            'The user has turned off agent calls (Settings → Voice calls), so nothing rang. Reach them another way if it matters, and if being able to ring them would help with what they asked, offer to turn calls on with patch_offer_feature({ feature: "agentCalls", reason }).',
        }));
      }
      const said = message !== undefined && message.trim() !== '' ? message : undefined;
      return {
        // Words are the server's to ask about, on their way to an open call; allowed, they are said or rung with.
        uses:
          said === undefined
            ? onChat(req, targetChatId, daemon, chatVoice(targetChatId, 'Ring from it'))
            : [],
        value: { targetChatId, message },
        run: async () => {
          if (daemon.chatState.get(targetChatId) === undefined) {
            const all = await deps.listAccountChats(HOST_CALLER_ID, 'all').catch((err: unknown) => {
              throw relayFailure(err);
            });
            if (!all.some((c) => c.chatId === targetChatId)) chatOrRefuse(targetChatId);
          }
          // A session already open takes the message as speech at the next pause: ringing a surface the
          // user is already on would be the wrong doorbell, and it is the only way a quiet hands-free
          // session ever speaks.
          const spokenIntoOpenCall =
            said !== undefined &&
            (await attempt((asking) =>
              deps.interruptOpenCall(targetChatId, said, callerChatId, asking),
            ).catch((err: unknown) => {
              throw relayFailure(err);
            }));
          if (!spokenIntoOpenCall) {
            emitWire({
              type: 'patch.call',
              chatId: targetChatId,
              ...(message !== undefined ? { message } : {}),
            });
          }
          return { ok: true, spokenIntoOpenCall };
        },
      };
    }),
  );

  kit.route(
    app,
    endCall,
    serverDecides(async ({ body: { chatId, message }, req, attempt }) => {
      const callerChatId = callerChat(req);
      return {
        ok: true,
        ended: await attempt((asking) =>
          deps.endOpenCall(chatId ?? callerChatId, message, callerChatId, asking),
        ).catch((err: unknown) => {
          throw err instanceof RemoteRelayError ? relayFailure(err) : err;
        }),
      };
    }),
  );

  kit.route(
    app,
    playCallAudio,
    asks(({ body: { chatId, source }, req, attempt }) => {
      const callerChatId = callerChat(req);
      const file = isClipUrl(source)
        ? undefined
        : reading('audio_file_not_found', () =>
            pinFile(fileRoots(callerChatId), source, CLIP_FILE),
          );
      const shown = file && toShow(file);
      const load = async (): Promise<Int16Array> =>
        decodeClip(file ? readPinned(file) : await fetchClip(source));
      return {
        uses: shown?.uses ?? [],
        value: { chatId, source, file: shown?.file },
        run: async () => {
          const pcm = await load().catch((err: Error) => {
            throw refuse(400, 'audio_unreadable', `could not play ${source}: ${err.message}`);
          });
          const outcome = await attempt((asking) =>
            deps.playCallClip(chatId ?? callerChatId, pcm, callerChatId, asking),
          ).catch((err: Error) => {
            throw err instanceof Refusal ? err : refuse(409, 'audio_refused', err.message);
          });
          return {
            ok: true,
            played: outcome === 'played',
            ...(outcome === 'no_call' ? { note: 'No voice call is open on this chat.' } : {}),
            ...(outcome === 'cut_off'
              ? { note: 'The user spoke over the clip, or the call ended.' }
              : {}),
          };
        },
      };
    }),
  );

  kit.route(
    app,
    switchCall,
    serverDecides(async ({ body: { chatId, chat, message }, req, attempt }) => {
      const callerChatId = callerChat(req);
      const from = chatId ?? callerChatId;
      const named = await deps.callChatNamed(callerChatId, chat).catch((err: unknown) => {
        throw err instanceof ChatLookupError ? refuse(409, 'switch_refused', err) : err;
      });
      const moved = await attempt((asking) =>
        deps.switchOpenCall(from, named, message, callerChatId, asking),
      );
      if (!moved.open) return { ok: true, moved: false };
      if (!moved.outcome.ok) throw refuse(409, 'switch_refused', moved.outcome.message);
      return { ok: true, moved: true, chatId: moved.outcome.chatId, name: moved.outcome.name };
    }),
  );
}
