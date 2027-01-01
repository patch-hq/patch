// The hosts' call records as a slice of a surface's voice store (spec/07 § A call is a record),
// and the surface's place among them. What a record means for the surface's own call view is the
// surface's to say, since each keeps that view in its own shape: it passes `view`.

import { SWITCH_NOTICE_MAX_MS } from '@patch/wire/call-bar';
import { CallSurface, type CallStore } from '@patch/wire/call-controller';
import {
  applyCallRecord,
  EMPTY_CALL_SET,
  heldBy,
  replaceCallSet,
  type CallSet,
} from '@patch/wire/call-model';
import type { CallRequest } from '@patch/wire/call-command';
import { callStartRefused } from '../changes/kinds.js';
import { changeNow } from '../changes/submit.js';
import { outbox } from '../delivery/outbox.js';

export interface CallRecordHooks<S extends CallStore> {
  /** The surface's view of the call it holds, drawn from the records. */
  view(state: S, calls: CallSet, surfaceId: string | null): Partial<S>;
  /** A start this surface asked for was refused, or ended before it began: whatever it was waiting on is not pending any more. */
  refused(state: S): Partial<S>;
  /** The "switched to" notice the view holds, if any; it goes after SWITCH_NOTICE_MAX_MS whatever the new chat does. */
  notice(state: S): object | null | undefined;
  clearNotice(state: S): Partial<S>;
}

export function createCallRecordSlice<S extends CallStore>(
  set: (update: (state: S) => Partial<S>) => void,
  get: () => S,
  hooks: CallRecordHooks<S>,
): CallStore {
  const callRefused = (): void => set(hooks.refused);
  callStartRefused.subscribe(callRefused);
  let expiring: object | null = null;
  const expireNotice = (): void => {
    const notice = hooks.notice(get());
    if (!notice || notice === expiring) return;
    expiring = notice;
    setTimeout(
      () => set((s) => (hooks.notice(s) === notice ? hooks.clearNotice(s) : {})),
      SWITCH_NOTICE_MAX_MS,
    );
  };
  return {
    calls: EMPTY_CALL_SET,
    incomingCall: null,
    callRefused,
    setIncoming: (incomingCall) => set(() => ({ incomingCall }) as Partial<S>),
    applyCallRecord(record, surfaceId) {
      set((s) => {
        const calls = applyCallRecord(s.calls, record);
        const view = hooks.view(s, calls, surfaceId);
        const refused =
          surfaceId !== null &&
          record.state === 'ended' &&
          record.surfaceId === surfaceId &&
          heldBy(calls, surfaceId).length === 0;
        return refused ? { ...view, ...hooks.refused(s) } : view;
      });
      expireNotice();
    },
    setCallSet: (records, surfaceId) =>
      set((s) => hooks.view(s, replaceCallSet(s.calls, records), surfaceId)),
    markCallEnded(callId, surfaceId) {
      set((s) => {
        const record = s.calls.calls[callId];
        if (record === undefined) return {};
        const ended = { ...record, state: 'ended' as const, rev: record.rev + 1 };
        return hooks.view(s, applyCallRecord(s.calls, ended), surfaceId);
      });
    },
  };
}

let seq = 0;

/** What a surface asks of a call: a change under its own id, done once the server has handed it to the call's host. */
export const callCommands = {
  request(request: CallRequest): void {
    changeNow('call.command', {
      type: 'call.command',
      requestId: `${request.op}-${Date.now().toString(36)}-${seq++}`,
      askedAt: Date.now(),
      ...request,
    });
  },
  withdrawStart(): void {
    for (const e of outbox.list()) {
      if (e.kind !== 'change' || e.name !== 'call.command') continue;
      if ((e.body as CallRequest).op === 'start') outbox.discard(e.lane, e.localId);
    }
  },
};

/** This surface's place among the calls: the one it holds, what rings for it, what it asks of the host. */
export function createCallSurface(o: {
  surfaceId(): string | null;
  surfaceKind(): string | null;
  store(): CallStore;
}): CallSurface {
  const surface = new CallSurface({
    ...o,
    commands: {
      request: (request) => callCommands.request(request),
      withdrawStart: () => callCommands.withdrawStart(),
    },
  });
  callStartRefused.subscribe(() => surface.giveUpStart());
  return surface;
}
