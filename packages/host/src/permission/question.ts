// The clock of a request: how long the agent's own question waits, and the window a person looking at the chat
// gives it back. Nothing else in Patch expires (spec/02 § Questions are not approvals).

import {
  QUESTION_EXPIRY_SECONDS_DEFAULT,
  QUESTION_EXPIRY_SECONDS_MAX,
  QUESTION_EXPIRY_SECONDS_MIN,
} from '@patch/wire';
import type { ChatPart } from '../chat/context.js';
import { KeyedTimers } from '../chat/keyedTimers.js';
import { ASK_USER_QUESTION, type QuestionExpirySetting } from '../chat/permissionPolicy.js';
import type { Request } from './requests.js';

interface ClockDeps {
  host: ChatPart<never>;
  /** Everything open, for the question a chat's surfaces look at. */
  requests: () => Iterable<Request>;
  /** The window ran out. */
  expire: (requestId: string) => void;
}

export class QuestionClock {
  private readonly timers = new KeyedTimers();
  private readonly surfaceFocus = new Map<string, string | null>();
  private setting: QuestionExpirySetting = {
    enabled: true,
    seconds: QUESTION_EXPIRY_SECONDS_DEFAULT,
  };

  constructor(private readonly d: ClockDeps) {}

  /** Throws on a window outside the wire's bounds: a clamp would leave Settings showing a number the host is not running. */
  set(next: { enabled?: boolean; seconds?: number }): void {
    if (next.seconds !== undefined) {
      if (
        !Number.isInteger(next.seconds) ||
        next.seconds < QUESTION_EXPIRY_SECONDS_MIN ||
        next.seconds > QUESTION_EXPIRY_SECONDS_MAX
      ) {
        throw new Error(
          `question expiry must be a whole number of seconds between ${QUESTION_EXPIRY_SECONDS_MIN} and ${QUESTION_EXPIRY_SECONDS_MAX}, got ${next.seconds}`,
        );
      }
      this.setting.seconds = next.seconds;
    }
    if (next.enabled !== undefined) this.setting.enabled = next.enabled;
  }

  current(): QuestionExpirySetting {
    return { ...this.setting };
  }

  /** The user is typing into the open question card: give it a fresh window. */
  noteActivity(chatId: string): void {
    this.refresh(chatId);
  }

  /**
   * A surface named which chat it has open. Each edge that touches a chat
   * restarts its pending question's clock; a repeat is not an edge.
   */
  noteFocus(surfaceId: string, chatId: string | null): void {
    const previous = this.surfaceFocus.get(surfaceId) ?? null;
    this.surfaceFocus.set(surfaceId, chatId);
    if (previous === chatId) return;
    if (previous !== null) this.refresh(previous);
    if (chatId !== null) this.refresh(chatId);
  }

  isFocused(chatId: string): boolean {
    for (const focused of this.surfaceFocus.values()) if (focused === chatId) return true;
    return false;
  }

  /** (Re)start a request's clock; a paused clock (someone is looking at the chat) holds at a full window. */
  arm(requestId: string, windowMs: number, paused: boolean): void {
    this.timers.clear(requestId);
    if (paused) return;
    this.timers.set(requestId, windowMs, () => this.d.expire(requestId));
  }

  clear(requestId: string): void {
    this.timers.clear(requestId);
  }

  dispose(): void {
    this.timers.dispose();
  }

  /** A fresh full window for the chat's pending question, at the window it was asked with. */
  refresh(chatId: string): void {
    const found = [...this.d.requests()].find(
      (r) => r.ev.chatId === chatId && r.ev.request.tool === ASK_USER_QUESTION,
    );
    if (!found) return;
    const old = found.ev.expiry;
    if (old === undefined) return;
    const paused = this.isFocused(chatId);
    const expiry = {
      at: this.d.host.now() + old.windowMs,
      windowMs: old.windowMs,
      ...(paused ? { paused: true as const } : {}),
    };
    // Kept as the pending request so a replay carries the deadline announced here.
    found.ev = { ...found.ev, expiry };
    this.arm(found.ev.requestId, old.windowMs, paused);
    this.d.host.events.emit({
      type: 'chat.permission_expiry_update',
      chatId,
      requestId: found.ev.requestId,
      expiry,
      seq: this.d.host.events.nextSeq(chatId),
    });
  }
}
