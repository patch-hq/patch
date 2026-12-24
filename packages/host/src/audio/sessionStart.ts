import type { Logger } from 'pino';
import { deriveVoiceSurface, type AudioSessionStartEvent } from '@patch/wire/audio';
import type { VoiceTokenClaims } from '@patch/auth';
import type { CallLife } from './callLife.js';
import { CLOSE_NORMAL, END_BY_AGENT } from './closeCodes.js';
import type { Connection } from './connection.js';
import { MicLevelWatch } from './micLevel.js';
import type { AudioServerOptions } from './serverOptions.js';
import { openIo } from './sessionIo.js';
import { buildSession } from './sessionFactory.js';
import { isCall, type ActiveSession, type SessionTable } from './sessionTable.js';
import type { SessionInit } from './session.js';
import { planVoice } from './voicePlan.js';
import { continuedMessage, hostBackMessage } from './voiceAgent.js';

export interface StartDeps {
  opts: AudioServerOptions;
  log: Logger;
  table: SessionTable;
  life: CallLife;
}

/**
 * Open the session an admitted `session_start` asks for: redial a held call, or
 * check the cap, plan the backend, build the engine and register it. A refusal
 * closes the connection and leaves nothing open.
 */
export function startSession(
  { opts, log, table, life }: StartDeps,
  conn: Connection,
  claims: VoiceTokenClaims,
  start: AudioSessionStartEvent,
): void {
  const surface = deriveVoiceSurface({
    role: start.role,
    surfaceKind: start.surfaceKind,
    ...(start.mode !== undefined ? { mode: start.mode } : {}),
  });
  const appCall = surface === 'call' || surface === 'hands-free';
  let restored = false;
  let unspoken = '';
  let arrived = false;
  // An app call is a record on the host: it says whether this dial is a new call, a
  // redial of one whose line dropped, or one that is over.
  if (appCall) {
    const dialled = opts.calls.dial({
      ...(start.callId !== undefined ? { callId: start.callId } : {}),
      ...(start.resumes !== undefined ? { resumes: start.resumes } : {}),
      ...(start.takeOver === true ? { takeOver: true } : {}),
      sessionId: start.sessionId,
      chatId: start.chatId,
      surfaceId: start.surfaceId,
      surfaceKind: String(start.surfaceKind),
    });
    if ('refused' in dialled) {
      log.info(
        { callId: start.callId, resumes: start.resumes },
        `audio: ${dialled.refused}, ending the dial`,
      );
      conn.ws.close(CLOSE_NORMAL, END_BY_AGENT);
      return;
    }
    conn.callId = dialled.record.callId;
    conn.dialledSession = dialled.resume ?? start.sessionId;
    restored = dialled.afterRestart;
    unspoken = dialled.unspoken;
    arrived = dialled.arrived;
    if (dialled.resume !== null) {
      const prior = table.call(dialled.resume);
      if (prior === undefined || prior.init.accountId !== start.accountId) {
        throw new Error(
          `call ${conn.callId} names session ${dialled.resume}, which this host does not hold`,
        );
      }
      life.resume(prior, conn.ws, conn.callId, start.sessionId);
      conn.started = true;
      conn.key = prior.id;
      return;
    }
  }
  if (table.size >= opts.maxConcurrentSessions) {
    conn.refuse({
      code: 'concurrency_cap',
      message: `voice session cap reached (${opts.maxConcurrentSessions}); try again shortly`,
    });
    return;
  }

  const {
    type: _t,
    token: _k,
    voiceToken: _v,
    callId: _c,
    resumes: _r,
    takeOver: _o,
    ...init
  } = start;
  const plan = planVoice(opts, claims, start, surface);
  if ('code' in plan) return conn.refuse(plan);
  const io = openIo({ log, calls: opts.calls, providerLimits: opts.providerLimits }, conn.ws, {
    sessionId: start.sessionId,
    chatId: start.chatId,
    callId: conn.callId,
    device: surface === 'device',
  });
  const built = buildSession(
    opts,
    plan,
    init,
    io,
    life.hooks(start.sessionId, io.link),
    table,
    log,
  );
  if ('code' in built) return conn.refuse(built);

  const now = Date.now();
  const base = {
    id: start.sessionId,
    init: init as SessionInit,
    io,
    lastActivityAt: now,
    lastInboundAt: now,
    ...(conn.callId !== undefined ? { callId: conn.callId } : {}),
  };
  let entry: ActiveSession;
  if (built.kind === 'dictation') {
    built.dictation.start();
    entry = { kind: 'dictation', dictation: built.dictation, ...base };
  } else {
    built.session.onSessionStart();
    entry = {
      kind: 'call',
      session: built.session,
      ...(built.reopen ? { reopen: built.reopen } : {}),
      priorEngines: [],
      switchTimes: [],
      ...(appCall ? { call: { startedAt: now, mic: new MicLevelWatch() } } : {}),
      ...(built.handsFree ? { handsFree: built.handsFree } : {}),
      ...base,
    };
  }
  conn.started = true;
  table.add(entry);
  if (surface === 'call' && isCall(entry)) life.startCostGuard(entry);
  // A voice device's firmware does not echo the heartbeat.
  if (start.surfaceKind !== 'device') life.startHeartbeat(entry);
  if (appCall) opts.onCallStarted?.(init, conn.callId);
  if (restored) {
    opts.onCallRestored?.(start.chatId);
    table.call(start.sessionId)?.session.pushMessage(hostBackMessage());
  }
  if (arrived) opts.onCallArrived?.({ sessionId: start.sessionId, chatId: start.chatId });
  if (unspoken !== '') {
    const carried = table.call(start.sessionId)?.session.pushMessage(continuedMessage(unspoken));
    log.info(
      { sessionId: start.sessionId, chars: unspoken.length, carried },
      'audio: the call left off mid-reply, the new line carries on with the rest',
    );
  }
  // A live device session is announced to every surface.
  if (start.deviceId !== undefined) opts.onDeviceSession?.(start.deviceId, true);
  log.info(
    {
      sessionId: start.sessionId,
      surfaceKind: start.surfaceKind,
      surfaceId: start.surfaceId,
      chatId: start.chatId,
      active: table.size,
    },
    'audio: session started',
  );
}
