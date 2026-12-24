// Moving a call to another chat, wherever either lives (spec/07 § Switching a call's chat), and
// acting on a call from a chat on another host. An agent, a voice or a surface names a chat; only
// the server knows which hosts are involved. The target host takes the call first, and only then is
// the old host told to let go, so a refusal at any point leaves the call where it was.

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  folderName,
  type CallRecord,
  type CallTakeResponseEvent,
  type PatchCallActionEvent,
  type PatchCallActionResponseEvent,
  type PatchCallSwitchEvent,
  type WireEvent,
} from '@patch/wire';
import type { RefuseAway } from '../host-away-refusal.js';
import type { CallRelay } from './call-relay.js';

/** How long the target host has to take a call; under the 15 seconds the asking host waits. */
export const CALL_TAKE_TIMEOUT_MS = 10_000;
/** Far more changes than a call sees while it is being taken. */
const TAKEN_REV_LEAD = 1_000;
/** A clip runs for up to two minutes, and is answered once it has been heard. */
const CALL_ACTION_ROUTE_TTL_MS = 5 * 60_000;

interface Surface {
  surfaceId: string;
  surfaceKind: string;
}

interface ChatFacts {
  hostId: string;
  name?: string | null;
  folder: string;
}

export interface CallSwitcherDeps {
  logger: Logger;
  calls: Pick<CallRelay, 'find' | 'moved' | 'takeBegins' | 'takeEnds' | 'release' | 'records'>;
  chat(chatId: string): Promise<ChatFacts | undefined>;
  isOnline(hostId: string): boolean;
  /** Whether the host is recent enough to take a call and let one go. */
  callMoves(hostId: string): boolean;
  /** Whether the host has said what it can do since this server started. */
  hostDescribed(hostId: string): boolean;
  hostLabel(hostId: string): string;
  refuseAway: RefuseAway;
  sendToHost(hostId: string, event: WireEvent): boolean;
  sendToSurface(surfaceId: string, event: WireEvent): boolean;
  takeTimeoutMs?: number;
}

export type SwitchResult =
  | { moved: true; callId: string }
  | { moved: false; code: string; message: string }
  /** No call is open on the chat. */
  | { moved: false; none: true };

const refused = (code: string, message: string): SwitchResult => ({ moved: false, code, message });

export class CallSwitcher {
  private readonly takes = new Map<string, (r: CallTakeResponseEvent) => void>();
  /** Calls with a move under way: a second one waits for the user to ask again. */
  private readonly moving = new Set<string>();
  private readonly actions = new Map<string, { hostId: string; timer: NodeJS.Timeout }>();

  constructor(private readonly d: CallSwitcherDeps) {}

  /** A frame from a host; true when it was one of these. */
  async fromHost(event: WireEvent, hostId: string): Promise<boolean> {
    switch (event.type) {
      case 'patch.call_switch':
        await this.asked(event, hostId);
        return true;
      case 'call.take.response':
        this.takes.get(`${hostId} ${event.requestId}`)?.(event);
        return true;
      case 'patch.call_action':
        this.act(event, hostId);
        return true;
      case 'patch.call_action.response':
        this.acted(event);
        return true;
      default:
        return false;
    }
  }

  private async asked(event: PatchCallSwitchEvent, hostId: string): Promise<void> {
    const found = this.d.calls.find({ chatId: event.fromChatId });
    const result: SwitchResult =
      found === null || found.record.state === 'ringing'
        ? { moved: false, none: true }
        : await this.switchCall(found.record.callId, event.targetChatId, {
            ...(event.message !== undefined ? { message: event.message } : {}),
          });
    this.d.sendToHost(hostId, {
      type: 'patch.call_switch.response',
      requestId: event.requestId,
      ...(result.moved
        ? { ok: true, callId: result.callId }
        : 'none' in result
          ? { ok: true }
          : { ok: false, error: { code: result.code, message: result.message } }),
    });
  }

  /** A surface asked for the call to go to a chat, taking the call itself if another surface holds it. */
  async fromSurface(surface: Surface, to: { callId: string; chatId: string }): Promise<void> {
    const result = await this.switchCall(to.callId, to.chatId, { holder: surface });
    if (result.moved) return;
    this.d.sendToSurface(surface.surfaceId, {
      type: 'call.refused',
      ...to,
      message: 'none' in result ? 'The call is over.' : result.message,
    });
  }

  async switchCall(
    callId: string,
    chatId: string,
    opts: { message?: string; holder?: Surface } = {},
  ): Promise<SwitchResult> {
    if (this.moving.has(callId)) {
      return refused('busy', 'The call is already moving to another chat.');
    }
    this.moving.add(callId);
    try {
      return await this.move(callId, chatId, opts);
    } finally {
      this.moving.delete(callId);
    }
  }

  private async move(
    callId: string,
    chatId: string,
    opts: { message?: string; holder?: Surface },
  ): Promise<SwitchResult> {
    const { d } = this;
    const target = await d.chat(chatId);
    if (target === undefined) return refused('chat_not_found', `There is no chat ${chatId}.`);
    const from = d.calls.find({ callId });
    if (from === null) return { moved: false, none: true };
    const toName = nameOf(target);
    const taken = opts.holder !== undefined && opts.holder.surfaceId !== from.record.surfaceId;
    if (from.record.chatId === chatId && !taken) {
      return refused('already_there', `The call is already on "${toName}".`);
    }
    const there = d.calls.find({ chatId });
    if (there !== null && there.record.callId !== callId) {
      return refused('chat_on_call', `"${toName}" is on a call already.`);
    }
    if (!d.isOnline(target.hostId)) {
      const { message } = d.refuseAway(target.hostId);
      return refused('host_offline', `${message}, so the call stays where it is.`);
    }
    for (const hostId of new Set([target.hostId, from.hostId])) {
      if (!d.hostDescribed(hostId)) {
        return refused(
          'host_starting',
          `${d.hostLabel(hostId)} is still connecting, so the call stays where it is. Try again in a moment.`,
        );
      }
      if (!d.callMoves(hostId)) {
        return refused(
          'host_too_old',
          `Patch on ${d.hostLabel(hostId)} needs updating before a call can move, so the call stays where it is.`,
        );
      }
    }
    const left = await d.chat(from.record.chatId);
    const answer = await this.take(target.hostId, {
      // The old host goes on changing its record until it is released: the taken one stays newer.
      record:
        from.hostId === target.hostId
          ? from.record
          : { ...from.record, rev: from.record.rev + TAKEN_REV_LEAD },
      chatId,
      fromName: left === undefined ? from.record.chatId : nameOf(left),
      toName,
      ...(opts.message !== undefined ? { message: opts.message } : {}),
      ...(taken ? { holder: opts.holder } : {}),
    });
    if (!answer.ok || answer.record === undefined) {
      const why = answer.error ?? { code: 'internal', message: 'it gave no reason' };
      d.logger.warn(
        { callId, chatId, hostId: target.hostId, ...why },
        'calls: the move was refused',
      );
      return refused(why.code, why.message);
    }
    if (from.hostId !== target.hostId) {
      // The user may have hung up, paused or gone to another device meanwhile: that stands.
      const now = d.calls.find({ callId })?.record;
      if (
        now === undefined ||
        now.surfaceId !== from.record.surfaceId ||
        (now.state === 'paused') !== (from.record.state === 'paused')
      ) {
        d.calls.release(target.hostId, callId, true);
        return now === undefined
          ? { moved: false, none: true }
          : refused(
              'call_changed',
              'The call changed while it was moving, so it stays where it is.',
            );
      }
    }
    d.calls.moved(answer.record, target.hostId, toName);
    d.logger.info(
      { callId, from: from.hostId, to: target.hostId, chatId },
      'calls: the call moved to another chat',
    );
    return { moved: true, callId };
  }

  private async take(
    hostId: string,
    req: {
      record: CallRecord;
      chatId: string;
      fromName: string;
      toName: string;
      message?: string;
      holder?: Surface | undefined;
    },
  ): Promise<CallTakeResponseEvent> {
    const { d } = this;
    const requestId = randomUUID();
    const { callId } = req.record;
    const { holder, ...rest } = req;
    d.calls.takeBegins(callId, hostId);
    try {
      return await new Promise<CallTakeResponseEvent>((resolve) => {
        const key = `${hostId} ${requestId}`;
        const done = (r: CallTakeResponseEvent): void => {
          clearTimeout(timer);
          this.takes.delete(key);
          resolve(r);
        };
        const fail = (message: string): void =>
          done({
            type: 'call.take.response',
            requestId,
            ok: false,
            error: { code: 'daemon_unavailable', message },
          });
        const timer = setTimeout(() => {
          // It may have taken the call and its answer been lost: it must not go on running it too.
          if (d.calls.find({ callId })?.hostId !== hostId) d.calls.release(hostId, callId, true);
          fail(`${d.hostLabel(hostId)} did not answer, so the call stays where it is.`);
        }, d.takeTimeoutMs ?? CALL_TAKE_TIMEOUT_MS);
        this.takes.set(key, done);
        const sent = d.sendToHost(hostId, {
          type: 'call.take',
          requestId,
          ...rest,
          ...(holder !== undefined
            ? { holder: { surfaceId: holder.surfaceId, surfaceKind: holder.surfaceKind } }
            : {}),
        });
        if (!sent) fail(`${d.hostLabel(hostId)} cannot be reached, so the call stays where it is.`);
      });
    } finally {
      d.calls.takeEnds(callId);
    }
  }

  /** `patch_end_call`, `patch_play_audio` and a `patch_call` said into an open call, on the host running it. */
  private act(event: PatchCallActionEvent, fromHostId: string): void {
    const { d } = this;
    const answer = (outcome: Partial<PatchCallActionResponseEvent>): void =>
      void d.sendToHost(fromHostId, {
        type: 'patch.call_action.response',
        requestId: event.requestId,
        ok: true,
        ...outcome,
      });
    const chatId = event.action.kind === 'say' ? this.liveVoiceChat() : event.targetChatId;
    const on = chatId === null ? null : d.calls.find({ chatId });
    if (on === null || on.record.state === 'ringing') return answer({ outcome: 'no_call' });
    if (!d.isOnline(on.hostId)) {
      return answer({
        ok: false,
        error: { code: 'host_offline', message: `${d.refuseAway(on.hostId).message}.` },
      });
    }
    if (!d.hostDescribed(on.hostId)) {
      const message = `${d.hostLabel(on.hostId)} is still connecting. Try again in a moment.`;
      return answer({ ok: false, error: { code: 'host_starting', message } });
    }
    if (!d.callMoves(on.hostId)) {
      const message = `Patch on ${d.hostLabel(on.hostId)} needs updating first.`;
      return answer({ ok: false, error: { code: 'host_too_old', message } });
    }
    if (!d.sendToHost(on.hostId, { ...event, targetChatId: on.record.chatId })) {
      const message = `${d.hostLabel(on.hostId)} cannot be reached.`;
      return answer({ ok: false, error: { code: 'host_offline', message } });
    }
    const timer = setTimeout(() => this.actions.delete(event.requestId), CALL_ACTION_ROUTE_TTL_MS);
    timer.unref();
    this.actions.set(event.requestId, { hostId: fromHostId, timer });
  }

  /** The chat of the voice agent call the user is on, newest first. */
  private liveVoiceChat(): string | null {
    const live = this.d.calls
      .records()
      .filter((r) => r.kind === 'agent' && r.state === 'live')
      .sort((a, b) => b.startedAt - a.startedAt);
    return live[0]?.chatId ?? null;
  }

  private acted(event: PatchCallActionResponseEvent): void {
    const route = this.actions.get(event.requestId);
    if (route === undefined) {
      this.d.logger.warn({ requestId: event.requestId }, 'calls: an answer nobody waits for');
      return;
    }
    clearTimeout(route.timer);
    this.actions.delete(event.requestId);
    this.d.sendToHost(route.hostId, event);
  }
}

const nameOf = (chat: ChatFacts): string => chat.name?.trim() || folderName(chat.folder);
