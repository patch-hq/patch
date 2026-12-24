// Audio WSS endpoint — `wss://daemon:3003/audio/<sessionId>`.
//
// Surfaces (web/desktop/mobile) and the voice-device firmware open this WS
// after minting a one-shot voice token from `POST /api/voice/token`. The first
// frame must be `audio.session_start` carrying the token; from there JSON
// control envelopes (`@patch/wire/audio`) interleave with binary PCM16 frames.
// A session over the concurrency cap is closed with `audio.error { code: 'concurrency_cap' }`.
//
// Who owns what: admission.ts checks the token, frameRouter.ts drives one
// connection, sessionStart.ts opens its session (voicePlan.ts decides what it
// is, sessionFactory.ts builds it), callLife.ts runs it to its end, and
// sessionTable.ts holds the open ones, which this file's handle answers for.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { JtiReplayGuard } from './admission.js';
import { CallLife } from './callLife.js';
import { CLOSE_BAD_FRAME, CLOSE_NORMAL } from './closeCodes.js';
import { handleConnection } from './frameRouter.js';
import { isDirectSession } from './openai-direct.js';
import type { AudioServerHandle, AudioServerOptions, ClipOutcome } from './serverOptions.js';
import { callGap } from './voicePlan.js';
import { SessionTable, isPhoneCall } from './sessionTable.js';
import type { SessionState } from './session.js';
import type { VoiceSessionLike } from './voice-session-like.js';

export type { AudioServerHandle, AudioServerOptions, ClipOutcome } from './serverOptions.js';

const AUDIO_PATH_PREFIX = '/audio/';

/** How long a closing audio server waits for its clients to say goodbye. */
export const AUDIO_CLOSE_GRACE_MS = 1_000;

export async function startAudioServer(opts: AudioServerOptions): Promise<AudioServerHandle> {
  const log = opts.logger;
  const table = new SessionTable();
  const life = new CallLife(opts, table, log);
  const replay = new JtiReplayGuard(opts.nowMs);
  const router = { opts, log, table, life, replay };

  const http: Server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ noServer: true });

  http.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith(AUDIO_PATH_PREFIX)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const sessionId = req.url.slice(AUDIO_PATH_PREFIX.length).split('?')[0];
    if (!sessionId) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleConnection(router, ws, sessionId));
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port, '127.0.0.1', () => resolve());
  });
  log.info({ port: opts.port }, 'audio WSS listening');

  const speakCannedFor = (surfaceId: string, text: string): boolean => {
    const active = table.onSurface(surfaceId);
    if (!active || active.held !== undefined) return false;
    log.info(
      { surfaceId, sessionId: active.id, textLen: text.length },
      'audio: speakCanned dispatching Kokoro TTS to device session',
    );
    active.session
      .speak(text)
      .then(() =>
        log.info({ surfaceId, sessionId: active.id }, 'audio: speakCanned TTS stream completed'),
      )
      .catch((err: Error) =>
        log.warn({ err: err.message, surfaceId }, 'audio: speakCanned failed'),
      );
    return true;
  };
  const openCall = (sessionId: string): ReturnType<SessionTable['call']> & object => {
    const active = table.call(sessionId);
    if (!active) throw new Error(`no open call ${sessionId}`);
    return active;
  };

  return {
    address(): AddressInfo {
      const addr = http.address();
      if (!addr || typeof addr === 'string') throw new Error('audio: server not listening');
      return addr;
    },
    activeCount: () => table.size,
    phoneCallActive: () => table.all().some(isPhoneCall),
    sessionById: (sessionId): VoiceSessionLike | undefined => table.call(sessionId)?.session,
    getSessionState: (sessionId): SessionState | undefined =>
      table.call(sessionId)?.session.getState(),
    sessionsOnChat: (chatId) =>
      table
        .calls()
        .map((a) => a.session)
        .filter((session) => session.getCurrentChatId() === chatId),
    retargetCall(sessionId, chatId) {
      const entry = openCall(sessionId);
      entry.session.setFocus(chatId);
      entry.init = { ...entry.init, chatId };
    },
    callOfSession: (sessionId) => table.call(sessionId)?.callId,
    callRefusal() {
      if (table.size >= opts.maxConcurrentSessions) {
        return `voice session cap reached (${opts.maxConcurrentSessions})`;
      }
      return callGap(opts)?.message ?? null;
    },
    closeLine(sessionId, reason) {
      const entry = table.get(sessionId);
      if (entry !== undefined) {
        life.endHere(entry, reason === 'transferred' ? CLOSE_BAD_FRAME : CLOSE_NORMAL, reason);
      }
    },
    setFocusForSurface: (surfaceId, chatId) => table.onSurface(surfaceId)?.session.setFocus(chatId),
    injectUtterance(surfaceId, text) {
      const active = table.onSurface(surfaceId);
      if (!active) return false;
      active.session.injectTranscript(text).catch((err: Error) => {
        log.warn({ err: err.message, surfaceId }, 'audio: injectUtterance failed');
      });
      return true;
    },
    speakCanned: speakCannedFor,
    interruptOpenCall(text) {
      // The surface the user is actually at wins: the one that last heard something.
      const heard = table.all().filter((a) => isPhoneCall(a) && a.held === undefined);
      const target = heard.reduce<(typeof heard)[number] | undefined>(
        (best, a) => (best === undefined || a.lastActivityAt > best.lastActivityAt ? a : best),
        undefined,
      );
      return target !== undefined && speakCannedFor(target.init.surfaceId, text);
    },
    async playClip(chatId, pcm24): Promise<ClipOutcome> {
      const target = table
        .appCallsOn(chatId)
        .filter((a) => a.held === undefined)
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
      if (target === undefined) return 'no_call';
      if (isDirectSession(target.session)) {
        throw new Error(
          'this call runs straight between the surface and OpenAI, so the host cannot put audio into it',
        );
      }
      return (await target.io.clips.play(pcm24)) ? 'played' : 'cut_off';
    },
    openCallIdsOn: (chatId) => table.appCallsOn(chatId).map((a) => a.id),
    async endOpenCall(chatId, goodbye) {
      const targets = table.appCallsOn(chatId);
      for (const active of targets) {
        if (goodbye !== undefined && goodbye.trim() !== '') {
          // A goodbye that cannot be spoken must not leave the line open: the call ends either way, loudly.
          await active.session.speak(goodbye).catch((err: Error) => {
            log.warn({ err: err.message, chatId }, 'audio: endOpenCall goodbye failed');
          });
        }
        life.hangUpByAgent(active);
      }
      return targets.length > 0;
    },
    endSession: (sessionId) => life.hangUpByAgent(openCall(sessionId)),
    endSessionNow: (sessionId) => life.hangUpByUser(openCall(sessionId)),
    async close(): Promise<void> {
      life.shutdown();
      // Say goodbye, then drop whatever has not gone: a phone that vanished
      // never answers the close handshake and `wss.close` waits for every client.
      const stragglers = setTimeout(() => {
        for (const client of wss.clients) client.terminate();
        http.closeAllConnections();
      }, AUDIO_CLOSE_GRACE_MS);
      stragglers.unref();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
      clearTimeout(stragglers);
    },
  };
}
