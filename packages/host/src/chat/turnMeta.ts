import type { SendMode } from '../providers/session.js';
import type { LedgerEntry, TurnMeta } from '../session/ledger.js';
import type { SendInputOptions } from '../sendOptions.js';
import { agentFrame, inboundOfTurn } from './prompt.js';
import type { TurnRequest } from './turnRequest.js';

// What a message hands the session about the turn it starts, and the request that turn is begun from again.

export function modeOf(req: SendInputOptions): SendMode {
  return req.sendNow ? 'now' : req.afterTurn ? 'afterTurn' : 'normal';
}

/** What the person sent, kept so a waiting message can be built again from it. */
export function askedOf(req: SendInputOptions): NonNullable<TurnMeta['asked']> {
  return {
    message: req.message,
    ...(req.attachments !== undefined ? { attachments: req.attachments } : {}),
    ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
  };
}

export function turnMetaOf(req: SendInputOptions): TurnMeta {
  return {
    ...(req.origin === 'machine' ? { origin: 'machine' as const } : {}),
    ...(req.jobTrigger ? { jobTrigger: true } : {}),
    ...(req.job ? { job: req.job } : {}),
    ...(req.restricted ? { restricted: true as const } : {}),
    ...(req.from ? { from: req.from } : {}),
    ...(req.panel ? { panel: req.panel } : {}),
    ...(req.hookTrigger ? { hookTrigger: req.hookTrigger } : {}),
    ...(req.goalTrigger ? { goalTrigger: req.goalTrigger } : {}),
    ...(req.started ? { started: req.started } : {}),
    ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
    ...(req.deliverDrawn !== undefined ? { drawnSeq: req.deliverDrawn } : {}),
    ...(req.fork ? { fork: req.fork } : {}),
    ...(req.ahead ? { ahead: true } : {}),
    asked: askedOf(req),
    ...agentFrame(inboundOfTurn(req), req.job),
  };
}

export function requestOf(chatId: string, entry: LedgerEntry): TurnRequest {
  const { turn } = entry;
  return {
    chatId,
    message: entry.content,
    localId: entry.localId,
    ...(turn.origin ? { origin: turn.origin } : {}),
    ...(turn.jobTrigger ? { jobTrigger: true } : {}),
    ...(turn.job ? { job: turn.job } : {}),
    ...(turn.restricted ? { restricted: true as const } : {}),
    ...(turn.from ? { from: turn.from } : {}),
    ...(turn.panel ? { panel: turn.panel } : {}),
    ...(turn.hookTrigger ? { hookTrigger: turn.hookTrigger } : {}),
    ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger as TurnRequest['goalTrigger'] } : {}),
    ...(turn.started ? { started: turn.started } : {}),
    ...(turn.retryOfSeq !== undefined ? { retryOfSeq: turn.retryOfSeq } : {}),
    ...(turn.drawnSeq !== undefined ? { drawnSeq: turn.drawnSeq } : {}),
    ...(turn.fork ? { fork: turn.fork } : {}),
  };
}
