import type { Logger } from 'pino';
import type { WebSocket } from 'ws';
import type { LiveCallCost } from '@patch/wire/audio';
import { startCallHeartbeat } from './call-heartbeat.js';
import { costLimitMessage, startCostGuard } from './call-cost-guard.js';
import {
  CLOSE_BAD_FRAME,
  CLOSE_NORMAL,
  END_BY_AGENT,
  END_BY_USER,
  closeReason,
} from './closeCodes.js';
import { isDirectSession } from './openai-direct.js';
import { RECONNECT_BURST, RECONNECT_BURST_WINDOW_MS } from './providerClose.js';
import type { AudioServerOptions } from './serverOptions.js';
import { sendEvent, type SessionIo } from './sessionIo.js';
import type { SessionHooks } from './sessionFactory.js';
import {
  isCall,
  isPhoneCall,
  type ActiveCall,
  type ActiveSession,
  type SessionTable,
} from './sessionTable.js';
import { liveCallCost, mergeEngineCostings } from './voiceCost.js';
import type { CallCarry } from './voiceAgentCall.js';

/**
 * An app session whose surface has sent nothing for this long is over (spec/02
 * § Self-update holds for calls): a live app streams its microphone and answers
 * the heartbeat every second, so only a connection that died without closing
 * goes this quiet. Left open, it would hold every update for ever.
 */
export const SILENT_SESSION_MS = 5 * 60_000;

export type LifeDeps = Pick<
  AudioServerOptions,
  | 'calls'
  | 'onIdle'
  | 'onDeviceSession'
  | 'onSessionClosed'
  | 'onCallEnded'
  | 'onProviderSessionSwitched'
  | 'heartbeatIntervalMs'
  | 'silentSessionMs'
  | 'getCallCostLimits'
>;

/** What a call has cost so far across every provider session it has run. */
function runningCost(active: ActiveCall): LiveCallCost {
  return liveCallCost(
    mergeEngineCostings([...active.priorEngines, active.session.engineCosting()]),
  );
}

/**
 * The life of an open session after it starts: its heartbeat and spend guard,
 * a dropped line held for its device to redial (spec/07 § A dropped call comes
 * back), a provider's session limit swapped for a new session, and the end —
 * on purpose or by drop — with everything that must be told.
 */
export class CallLife {
  /** Connections closed on purpose, with why: their close is not a drop, and the reason is what the end is logged with. */
  private readonly closedHere = new WeakMap<WebSocket, string>();

  constructor(
    private readonly d: LifeDeps,
    private readonly table: SessionTable,
    private readonly log: Logger,
  ) {}

  closedWith(ws: WebSocket): string | undefined {
    return this.closedHere.get(ws);
  }

  /** Close `ws` on purpose, saying why. */
  closeSocket(ws: WebSocket, why: string, code?: number, reason?: string): void {
    this.closedHere.set(ws, why);
    if (ws.readyState === ws.OPEN) ws.close(code, reason);
  }

  /** End `active` now: finish the session, then close its connection if open. */
  endHere(active: ActiveSession, code: number, reason?: string): void {
    const { socket } = active.io.link;
    this.closedHere.set(socket, reason ?? 'closed');
    // The session ends now, provider conversation included; the close that follows finds nothing left.
    this.finish(active, reason ?? 'closed');
    if (socket.readyState === socket.OPEN) socket.close(code, reason);
  }

  /** The agent hangs up: a clean end, never read as a drop. */
  hangUpByAgent(active: ActiveSession): void {
    // What the agent said last may still be waiting to be sent to a device: let it go first.
    active.io.deviceSink?.drain();
    this.endHere(active, CLOSE_NORMAL, END_BY_AGENT);
  }

  /** The user hung up: the same end, but a device drops what it has queued instead of playing it out. */
  hangUpByUser(active: ActiveSession): void {
    this.endHere(active, CLOSE_NORMAL, END_BY_USER);
  }

  /** The provider side died, or the call hit a limit it cannot go on past: end the session and tell the surface why. */
  fatal(sessionId: string, link: SessionIo['link']): SessionHooks['onFatal'] {
    return (message) => {
      const entry = this.table.get(sessionId);
      const reason = closeReason(message);
      if (entry !== undefined) this.endHere(entry, CLOSE_BAD_FRAME, reason);
      else this.closeSocket(link.socket, reason, CLOSE_BAD_FRAME, reason);
    };
  }

  hooks(sessionId: string, link: SessionIo['link']): SessionHooks {
    return { onFatal: this.fatal(sessionId, link), onSessionEnded: (c) => this.swap(sessionId, c) };
  }

  /** The surface's socket closed: a call whose line dropped is held, any other session is over. */
  socketClosed(ws: WebSocket, active: ActiveSession): void {
    if (active.io.link.socket !== ws) return;
    // A call run by the surface with the provider has no session here to hold: redialling starts from the chat.
    if (
      isCall(active) &&
      active.call !== undefined &&
      active.init.surfaceKind !== 'device' &&
      !this.closedHere.has(ws) &&
      !isDirectSession(active.session)
    ) {
      this.hold(active);
      return;
    }
    this.finish(active, this.closedHere.get(ws) ?? 'connection_closed');
  }

  /** The device's line went quiet: keep the session, and the call's record says its holder may redial. */
  private hold(active: ActiveCall): void {
    active.heartbeat?.stop();
    delete active.heartbeat;
    active.session.setLine(false);
    active.held = { since: Date.now() };
    if (active.callId !== undefined) this.d.calls.lost(active.callId, active.id);
    this.log.warn(
      { sessionId: active.id },
      'audio: line lost, holding the call for its device to resume',
    );
  }

  /** A redial found its call's session still here, held: put `ws` on it, with its provider conversation and pushes. */
  resume(prior: ActiveCall, ws: WebSocket, callId: string, redialSessionId: string): void {
    if (prior.held !== undefined) delete prior.held;
    else prior.heartbeat?.stop();
    const old = prior.io.link.socket;
    prior.io.link.socket = ws;
    if (old !== ws) {
      this.closedHere.set(old, 'replaced_by_resume');
      old.terminate();
    }
    prior.lastActivityAt = prior.lastInboundAt = Date.now();
    // The first state that is not `connecting` is how the device knows the line is back.
    sendEvent(this.log, ws, {
      type: 'audio.state',
      sessionId: prior.id,
      state: prior.session.getState(),
    });
    this.startHeartbeat(prior);
    prior.session.setLine(true);
    this.d.calls.live(callId, prior.id);
    this.log.info(
      { sessionId: prior.id, redialSessionId },
      'audio: call resumed on a new connection',
    );
  }

  /**
   * Every app session carries the heartbeat: a call's surface shows lost contact
   * by it, the host measures the round trip by its echoes, and it ends a
   * session whose surface has gone silent without closing. Neither the beat nor
   * its echo ends a line: only the socket closing, or that silence, does.
   */
  startHeartbeat(active: ActiveSession): void {
    const silentAfter = this.d.silentSessionMs ?? SILENT_SESSION_MS;
    active.heartbeat = startCallHeartbeat(
      active.id,
      (frame) => sendEvent(this.log, active.io.link.socket, frame),
      this.d.heartbeatIntervalMs,
      Date.now,
      isCall(active) && active.costGuard !== undefined ? () => runningCost(active) : undefined,
      () => {
        const silentMs = Date.now() - active.lastInboundAt;
        if (silentMs < silentAfter) return;
        this.log.error(
          {
            sessionId: active.id,
            role: active.init.role,
            surfaceKind: active.init.surfaceKind,
            silentMs,
          },
          'audio: session silent with its connection still open; ending it',
        );
        this.endHere(active, CLOSE_NORMAL, 'silent');
      },
    );
  }

  startCostGuard(active: ActiveCall): void {
    const { getCallCostLimits } = this.d;
    if (!getCallCostLimits) throw new Error('audio server: a call needs getCallCostLimits');
    active.costGuard = startCostGuard({
      cost: () => runningCost(active),
      limits: getCallCostLimits,
      warn: (w) => active.io.sendAudio({ type: 'audio.cost_warning', sessionId: active.id, ...w }),
      say: (text) => active.session.pushMessage(text),
      stop: (usd, limitUsd) => {
        const message = costLimitMessage(limitUsd);
        this.log.warn(
          { sessionId: active.id, usd, limitUsd },
          'audio: the call reached its cost limit, ending it',
        );
        active.io.sendAudio({
          type: 'audio.error',
          code: 'voice_cost_limit',
          message,
          sessionId: active.id,
        });
        this.fatal(active.id, active.io.link)(message);
      },
    });
  }

  /**
   * spec/07 § A provider's session limit — the provider ended its session for a
   * reason the call survives (its limit, an idle close, a dropped transport): a
   * new session takes its place, starting from the chat as it stands and
   * carrying what the call still owes. Sessions that keep ending at once are a
   * failure, not a limit, and end the call loudly.
   */
  private swap(sessionId: string, carry: CallCarry): void {
    const entry = this.table.call(sessionId);
    if (entry === undefined) return;
    const now = Date.now();
    entry.switchTimes = [...entry.switchTimes, now].filter(
      (t) => now - t < RECONNECT_BURST_WINDOW_MS,
    );
    try {
      if (entry.switchTimes.length >= RECONNECT_BURST) {
        throw new Error(
          `the provider ended ${entry.switchTimes.length} sessions within ${RECONNECT_BURST_WINDOW_MS / 1000} seconds`,
        );
      }
      if (entry.reopen === undefined)
        throw new Error('this engine has no session to open in its place');
      const prior = entry.session;
      entry.priorEngines.push(prior.engineCosting());
      prior.close('provider_session_limit').catch((err: Error) => {
        this.log.warn({ err: err.message, sessionId }, 'audio: old session close');
      });
      // The ring's reason was told at the start; the carried call is not a new ring.
      const { callReason: _told, ...rest } = entry.init;
      const next = entry.reopen({ ...rest, chatId: carry.chatId, mode: prior.getMode() }, carry);
      entry.session = next;
      next.onSessionStart();
      if (entry.held !== undefined) next.setLine(false);
      this.log.info(
        { sessionId, chatId: carry.chatId, switches: entry.priorEngines.length },
        'audio: provider session limit reached, the call went on in a new session',
      );
      entry.io.sendAudio({ type: 'audio.call_switched', sessionId });
      this.d.onProviderSessionSwitched?.({ init: entry.init, chatId: carry.chatId });
    } catch (err) {
      const reason = (err as Error).message;
      this.log.error(
        { err: reason, sessionId },
        'audio: could not carry the call on after its provider session limit',
      );
      const message = `The provider ended the session and the call could not carry on: ${reason}`;
      entry.io.sendAudio({ type: 'audio.error', code: 'voice_session_limit', message, sessionId });
      this.fatal(sessionId, entry.io.link)(message);
    }
  }

  /** The session is over: announce it, close the provider session, record what it did. */
  finish(active: ActiveSession, reason: string): void {
    active.heartbeat?.stop();
    active.io.deviceSink?.stop();
    if (isCall(active)) {
      active.io.clips.close();
      active.costGuard?.stop();
      active.handsFree?.followUp.close();
      void active.handsFree?.gate?.close().catch(() => undefined);
      void active.session.close(reason).catch(() => undefined);
    } else {
      active.dictation.close();
    }
    if (active.init.deviceId !== undefined) this.d.onDeviceSession?.(active.init.deviceId, false);
    // A phone-side voice-call ending lets a queued device event proceed (spec/16).
    this.d.onSessionClosed?.({ wasPhoneCall: isPhoneCall(active) });
    if (isCall(active) && active.call) {
      this.d.onCallEnded?.({
        init: active.init,
        ...(active.callId !== undefined ? { callId: active.callId } : {}),
        chatId: active.session.getCurrentChatId(),
        startedAt: active.call.startedAt,
        endedAt: Date.now(),
        engine: mergeEngineCostings([...active.priorEngines, active.session.engineCosting()]),
        ...(active.io.failure !== undefined ? { failure: active.io.failure } : {}),
      });
    }
    // What the session did, so "started" then "ended" says which failure it was.
    const stats = {
      ...(isCall(active) ? active.session.stats() : active.dictation.stats()),
      ...(isCall(active) && active.call !== undefined
        ? { micPeakDbfs: active.call.mic.peakDbfs() }
        : {}),
      ...(active.heartbeat !== undefined ? { heartbeat: active.heartbeat.stats() } : {}),
      ...(active.callLog !== undefined ? { callLog: active.callLog } : {}),
    };
    this.table.remove(active);
    if (this.table.size === 0) this.d.onIdle?.();
    // After the session has left the table, so the registry closing it finds nothing to close again.
    if (active.callId !== undefined) this.d.calls.sessionEnded(active.callId, active.id, reason);
    this.log.info(
      { sessionId: active.id, reason, active: this.table.size, ...stats },
      'audio: session ended',
    );
  }

  /** The host is shutting down: close every connection; sessions go with it. */
  shutdown(): void {
    for (const active of this.table.all()) {
      active.heartbeat?.stop();
      this.closedHere.set(active.io.link.socket, 'host_shutdown');
      try {
        active.io.link.socket.close();
      } catch {
        /* the socket was already gone */
      }
    }
    this.table.clear();
  }
}
