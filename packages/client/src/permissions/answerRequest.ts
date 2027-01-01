// A person's answer to a request, for every app (spec/10 § Asking a person). Only a press answers. An answer is
// busy until the host's echo says it took, so it is never settled by the press itself: the card stays up, and a
// refusal (the check, the server, the host) leaves it answerable.

import { useEffect, useState } from 'react';
import type { CheckProof } from '@patch/wire';
import type { Level } from '@patch/wire/access';
import { askToBeAllowed, proveAnswer, serverLacksCheck } from '../check/flow.js';
import { deviceChecker, type CheckerStatus } from '../check/checker.js';
import { setAnswering, useCheckStore, type Answering } from '../check/store.js';
import { stopWords, type CheckStop } from '../check/words.js';
import { useChatStore } from '../chat/store.js';
import { answerId, answerLane, submitChange } from '../changes/index.js';
import { outbox } from '../delivery/outbox.js';
import { sendRefused, storageWorked } from '../lib/storageRefused.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { platform } from '../platform.js';
import { errorCopy } from '@patch/wire';
import {
  canAnswerAway,
  findOpenRequest,
  needsCheck,
  pressCounts,
  type OpenRequest,
} from './openRequest.js';

/** Allow once, or at a level the request offered; or Deny, with the person's own words if they typed some. */
export type RequestAnswer = { allow: true; level?: Level } | { allow: false; reason?: string };

const busy = (a: Answering | undefined): a is 'checking' | 'sent' =>
  a === 'checking' || a === 'sent';

function send(r: OpenRequest, answer: RequestAnswer, check?: CheckProof): Promise<boolean> {
  // What the person pressed last is their answer: an earlier one still held or refused gives way.
  outbox.discard(answerLane(r.chatId, r.requestId), answerId(r.requestId, true));
  outbox.discard(answerLane(r.chatId, r.requestId), answerId(r.requestId, false));
  return submitChange('chat.answer', {
    type: 'chat.permission_response',
    chatId: r.chatId,
    requestId: r.requestId,
    ...(answer.allow
      ? {
          approve: true,
          decision: 'approve' as const,
          ...(answer.level ? { level: answer.level } : {}),
        }
      : {
          approve: false,
          decision: 'deny' as const,
          ...(answer.reason ? { reason: answer.reason } : {}),
        }),
    ...(check ? { check } : {}),
  }).then(
    () => {
      storageWorked();
      return true;
    },
    (err: unknown) => {
      sendRefused(err);
      return false;
    },
  );
}

/** Follow the answer in the outbox until the host has it, or the server refuses it. */
function follow(r: OpenRequest, sent: Promise<boolean>): void {
  const lane = answerLane(r.chatId, r.requestId);
  setAnswering(r.requestId, 'sent');
  const stop = outbox.subscribe((change) => {
    if (
      change.type === 'failed' &&
      [answerId(r.requestId, true), answerId(r.requestId, false)].includes(change.entry.localId)
    ) {
      stop();
      const { message, detail } = change.entry.failure!;
      setAnswering(r.requestId, { refused: detail ?? message });
    } else if (change.type === 'remove' && change.lane === lane) {
      stop();
      setAnswering(r.requestId, null);
      // The host's echo settles a chat's own card; a side thread's it does not reach.
      if (change.delivered && r.branchId !== undefined)
        useChatStore.getState().resolveSideThreadPermission(r.chatId, r.branchId, r.requestId);
    }
  });
  void sent.then((kept) => {
    if (kept) return;
    stop();
    setAnswering(r.requestId, null);
  });
}

/** Turning Computer use on is what allowing Screen control is for, the first time. */
function turnOnComputerUse(): void {
  const { preferences, update } = usePreferencesStore.getState();
  if (preferences !== null && !preferences.experimentalComputerUse)
    void update({ experimentalComputerUse: true }).catch((e: Error) =>
      platform().toast.error(errorCopy.failed('update'), { detail: e }),
    );
}

/**
 * Send a person's answer. A press that lands as a card takes another's place is ignored. Deny is never checked. Allow
 * on a request the device check covers is checked first, and is not held offline: the check needs the server, and a
 * proof is made for that card alone, so nothing held can be spent on another.
 */
export async function answerRequest(r: OpenRequest, answer: RequestAnswer): Promise<void> {
  const { requestId } = r;
  if (!pressCounts(requestId)) return;
  const under = useCheckStore.getState().answering[requestId];
  if (answer.allow && busy(under)) return;
  if (!needsCheck(r, answer) || serverLacksCheck()) {
    // An own tool's allow is held like any change while offline; the host's echo settles it.
    setAnswering(requestId, null);
    follow(r, send(r, answer));
    if (answer.allow && r.screen) turnOnComputerUse();
    return;
  }
  if (usePresenceStore.getState().connection !== 'connected') {
    setAnswering(requestId, 'offline');
    return;
  }
  useCheckStore.setState({ notice: null });
  setAnswering(requestId, 'checking');
  try {
    const level = answer.allow ? answer.level : undefined;
    const what = r.levels.find((l) => l.level === level)?.label ?? r.title;
    const checked = await proveAnswer(requestId, 'approve', what, level);
    // Denied while the system's window was open: that is the answer.
    if (useCheckStore.getState().answering[requestId] !== 'checking') return;
    if (!checked.ok) {
      setAnswering(requestId, checked.stop);
      if (checked.stop === 'unknown-device') {
        const asked = await askToBeAllowed();
        if (asked !== 'asked') setAnswering(requestId, asked);
      }
      return;
    }
    follow(r, send(r, answer, checked.proof));
  } catch (e) {
    setAnswering(requestId, null);
    platform().toast.error(errorCopy.failed('permission'), { detail: e as Error });
  }
}

/** A notification's button or a spoken yes. Only the host's own tools may be allowed this way; anything else is left for a person at a card. */
export function answerAway(chatId: string, requestId: string, allow: boolean): boolean {
  const r = findOpenRequest(chatId, requestId);
  if (!r || (allow && !canAnswerAway(r))) return false;
  follow(r, send(r, allow ? { allow: true } : { allow: false }));
  return true;
}

/** The host's echo settled the request, so an answer still held for it is not sent. */
export function dropHeldAnswer(chatId: string, requestId: string): void {
  for (const approve of [true, false])
    outbox.discard(answerLane(chatId, requestId), answerId(requestId, approve));
  setAnswering(requestId, null);
}

export interface AnswerState {
  /** A press is on its way: checking, or waiting for the host. */
  busy: boolean;
  /** Sent, and waiting for the host: too late to change by pressing again. */
  sent: boolean;
  /** Offline, and the answer is being kept until the connection is back. */
  held: boolean;
  /** Why it stopped, or null. */
  note: string | null;
  /** Whether this device can give the answer: one the check covers is not possible on a device that cannot check. */
  canGive(answer: RequestAnswer): boolean;
}

/** Why this device can never approve while the check is required, or null. A locked device is only a moment. */
export function useCannotApprove(): CheckStop | null {
  const required = useCheckStore((s) => s.server?.required === true);
  const checker = deviceChecker();
  const [status, setStatus] = useState<CheckerStatus | null>(null);
  useEffect(() => {
    if (required && checker) void checker.status().then(setStatus);
  }, [required, checker]);
  if (!required) return null;
  if (!checker) return 'update';
  if (status === 'unsupported') return 'cannot-check';
  if (status === 'no-lock' || status === 'no-policy') return status;
  return null;
}

export function useAnswerState(r: OpenRequest): AnswerState {
  const answering = useCheckStore((s) => s.answering[r.requestId]);
  const asking = useCheckStore((s) => s.join !== null);
  const notice = useCheckStore((s) => s.notice);
  const online = usePresenceStore((s) => s.connection === 'connected');
  const cannot = useCannotApprove();
  // It is said only where the check would be asked for: the group's own answers, or the widest level.
  const covered = needsCheck(r, { allow: true }) || r.levels.some((l) => l.level === 'all-agents');
  const stopped =
    cannot !== null && covered
      ? cannot
      : busy(answering) || answering === undefined || (asking && answering === 'unknown-device')
        ? null
        : answering;
  const kind = deviceChecker()?.kind;
  return {
    busy: busy(answering),
    sent: answering === 'sent',
    held: answering === 'sent' && !online,
    note: stopped ? stopWords(stopped, kind) : busy(answering) ? null : notice,
    canGive: (answer) => cannot === null || !needsCheck(r, answer),
  };
}
