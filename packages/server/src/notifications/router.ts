// Notification router (spec/09). The server is the one fanout point for the
// `notify` events hosts and the server itself raise. policy.ts decides where an
// event goes; this delivers it:
//
//   push      — Expo's push API to every registered phone. The phone drops a
//               normal or silent one for the chat it is showing.
//   desktop   — the `notify` wire event to every connected computer surface,
//               which drops a normal or silent one when the user is in that
//               chat on it.
//
// An event with no channel of its own goes to every computer, and to the phones
// too unless the user is at a computer (urgent, calls and asks always reach
// both).
//   speakers  — spoken on a connected voice device, or pushed when none is
//               reachable.
//
// NO FALLBACKS: a push with no backend or account throws; failures are logged to
// /data/undelivered.jsonl.

import { appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';
import type { NotificationLevel, NotifyChannel, NotifyEvent, WireEvent } from '@patch/wire';
import type { PresenceTracker } from '../presence.js';
import type { Registry } from '../registry.js';
import type { SurfaceConnections } from '../areas/connections.js';
import {
  deviceAllows,
  nativeRingPayload,
  pushPayload,
  reachesEveryDevice,
  ringsNatively,
  type PushPayload,
} from './policy.js';

export interface NotificationRouterDeps {
  logger: Logger;
  registry: Registry;
  presence: PresenceTracker;
  connections: SurfaceConnections;
  /** Where to land /data/undelivered.jsonl. */
  dataDir: string;
  /** Push backend — abstracts the Expo push API so tests can mock. */
  pushBackend?: PushBackend;
  /**
   * Speak an announcement on voice devices; returns how many it reached.
   * Unset, or 0 reached, and the notify is pushed instead (spec/09 § speakers).
   */
  announce?: (a: { chatId: string; message: string; deviceId?: string }) => Promise<number>;
  /**
   * True while the chat is snoozed. A snoozed chat is silent on every channel
   * (spec/09 § Snoozed chats): nothing routed for it is delivered or replayed,
   * except what the agent chose to send and what needs the user.
   */
  isChatSnoozed?: (chatId: string) => Promise<boolean>;
  /**
   * How much one signed-in device is notified (Settings → Notifications). Unset,
   * or a device with no entry, reads as `all`.
   */
  deviceLevel?: (surfaceId: string) => NotificationLevel | undefined;
  /** Override clock. */
  nowMs?: () => number;
}

/** A token Expo (or FCM behind it) refused, and whether no retry can ever fix it. */
export interface PushRejection {
  token: string;
  reason: string;
  permanent: boolean;
}

export interface PushSendResult {
  delivered: number;
  /** Every token Expo rejected at send time (logged to undelivered.jsonl). */
  failed: string[];
  /** The subset whose rejection is permanent — marked dead in the registry, never re-attempted. */
  permanentlyRejected: string[];
  /** Expo's error code (or message) per failed token, when it gave one. */
  reasons?: Record<string, string>;
  /**
   * Rejections found later, in the receipts for the pushes Expo accepted. Absent
   * when the backend has no receipts to read.
   */
  receipts?: Promise<PushRejection[]>;
}

export interface PushBackend {
  /** Send a push to a list of Expo push tokens. Throws on failure. */
  send(tokens: string[], payload: PushPayload): Promise<PushSendResult>;
}

export interface RouteOptions {
  /**
   * The agent itself chose to alert the user (`patch_notify`, `patch_ask_human`).
   * A snoozed chat is silent for everything Patch raises on its own, but the user
   * is not watching it, so what the agent deliberately sends is delivered anyway.
   */
  agentSent?: boolean;
}

export class NotificationRouter {
  private readonly deps: NotificationRouterDeps;

  constructor(deps: NotificationRouterDeps) {
    this.deps = deps;
  }

  /** Route a `notify` event: to its own channel if it names one, else to every computer and, when the user is away from them, the phones. */
  async route(event: NotifyEvent, opts: RouteOptions = {}): Promise<void> {
    if (
      opts.agentSent !== true &&
      event.needsYou !== true &&
      (await this.deps.isChatSnoozed?.(event.chatId))
    ) {
      this.deps.logger.info(
        { chatId: event.chatId, kind: event.kind },
        'notify dropped: chat is snoozed',
      );
      return;
    }
    const channels = this.channelsFor(event);
    const account = this.deps.registry.getAccount();
    this.deps.logger.info(
      {
        chatId: event.chatId,
        kind: event.kind,
        priority: event.priority,
        channels,
        explicit: event.channel !== undefined,
        computers: account ? this.deps.presence.computers(account.accountId, this.now()) : [],
      },
      'notify routed',
    );
    this.speak(event);
    for (const channel of channels) await this.deliver(channel, event);
  }

  /**
   * An urgent alert may carry a short line to read out. It goes to the phone and
   * desktop apps (those that have this notification turned on), which speak it in
   * the same no-microphone session a spoken `patch_call` uses (`chat.speak`).
   */
  private speak(event: NotifyEvent): void {
    if (event.priority !== 'urgent' || event.spoken === undefined) return;
    const wire: WireEvent = {
      type: 'chat.speak',
      callId: randomUUID(),
      chatId: event.chatId,
      message: event.spoken,
    };
    const allow = (surfaceId: string): boolean => this.allows(surfaceId, event);
    for (const kind of ['mobile', 'desktop'] as const)
      this.deps.connections.sendToKind(kind, wire, allow);
  }

  private channelsFor(event: NotifyEvent): NotifyChannel[] {
    if (event.channel) return [event.channel];
    return reachesEveryDevice(event) || !this.atComputer(event) ? ['desktop', 'push'] : ['desktop'];
  }

  /**
   * True when the user is at a computer that will show `event`. A computer whose
   * notifications are turned off for it (Settings → Notifications) shows
   * nothing, so being at it is no reason to keep the phone quiet.
   */
  private atComputer(event: NotifyEvent): boolean {
    const account = this.deps.registry.getAccount();
    if (!account) return false;
    return this.deps.presence
      .computers(account.accountId, this.now())
      .some((c) => c.state === 'active' && this.allows(c.surfaceId, event));
  }

  private allows(surfaceId: string, event: NotifyEvent): boolean {
    return deviceAllows(this.deps.deviceLevel?.(surfaceId), event);
  }

  private async deliver(channel: NotifyChannel, event: NotifyEvent): Promise<void> {
    try {
      switch (channel) {
        case 'push':
          await this.routePush(event);
          break;
        case 'desktop':
          this.routeDesktop(event);
          break;
        case 'speakers':
          await this.routeSpeakers(event);
          break;
      }
    } catch (err) {
      this.deps.logger.error(
        { chatId: event.chatId, channel, err: (err as Error).message },
        'notify routing failed',
      );
      this.logUndelivered(channel, event, (err as Error).message);
      throw err;
    }
  }

  private async routePush(event: NotifyEvent): Promise<void> {
    const account = this.deps.registry.getAccount();
    if (!account) throw new Error('push: no account bootstrapped');
    if (!this.deps.pushBackend) {
      throw new Error('push: no push backend configured (inject pushBackend)');
    }
    const records = this.deps.registry.listPushTokenRecords(account.accountId);
    const allowed = records.filter((r) => this.allows(r.surfaceId, event));
    const tokens = [...new Set(allowed.map((r) => r.token))];
    if (tokens.length === 0) {
      if (records.length > 0) {
        this.deps.logger.info(
          { chatId: event.chatId },
          'push: every registered device has turned this notification off',
        );
      } else {
        this.logUndelivered('push', event, 'no push tokens registered');
      }
      return;
    }
    // An agent's call rings natively on a phone that can, from a data-only push its
    // receiver runs on with the app closed; any other phone gets the visible push.
    const native = ringsNatively(event)
      ? new Set(allowed.filter((r) => r.ringsNatively === true).map((r) => r.token))
      : new Set<string>();
    const visible = tokens.filter((t) => !native.has(t));
    if (native.size > 0) await this.sendPush(event, [...native], nativeRingPayload(event), records);
    if (visible.length > 0) await this.sendPush(event, visible, pushPayload(event), records);
  }

  private async sendPush(
    event: NotifyEvent,
    tokens: string[],
    payload: PushPayload,
    records: { surfaceId: string; token: string }[],
  ): Promise<void> {
    const result = await this.deps.pushBackend!.send(tokens, payload);
    if (result.delivered > 0) {
      this.deps.logger.info(
        {
          chatId: event.chatId,
          tokens: result.delivered,
          urgent: payload.urgent,
          silent: payload.silent,
        },
        'push notify delivered',
      );
    }
    // Marked dead before logging so a dead token neither re-fails on every push
    // nor re-logs (spec/09: no retry queue).
    this.markDead(
      result.permanentlyRejected.map((token) => ({
        token,
        reason: result.reasons?.[token] ?? 'rejected',
      })),
    );
    if (result.receipts) {
      this.reportReceipts(
        event,
        result.receipts,
        new Map(records.map((r) => [r.token, r.surfaceId])),
      ).catch((err: Error) => {
        this.deps.logger.error({ err: err.message }, 'push: could not read Expo receipts');
        this.logUndelivered('push', event, `could not read Expo receipts: ${err.message}`);
      });
    }
    // Expo resolves with per-token failures rather than throwing, so deliver()'s
    // catch never sees them.
    if (result.failed.length > 0) {
      this.deps.logger.warn(
        { failed: result.failed.length, delivered: result.delivered },
        'push: partial failure',
      );
      this.logUndelivered(
        'push',
        event,
        `Expo push rejected ${result.failed.length} token(s): ${result.failed
          .map((t) => (result.reasons?.[t] ? `${t} (${result.reasons[t]})` : t))
          .join(', ')}`,
      );
    }
  }

  /**
   * What the receipts for an accepted push say. Receipt problems are the ones
   * the send call cannot see: Expo took the push and FCM refused it.
   */
  private async reportReceipts(
    event: NotifyEvent,
    receipts: Promise<PushRejection[]>,
    surfaceOf: Map<string, string>,
  ): Promise<void> {
    const rejections = await receipts;
    for (const r of rejections) {
      this.deps.logger.warn(
        { surfaceId: surfaceOf.get(r.token), reason: r.reason, permanent: r.permanent },
        'push: Expo receipt reports the push was not delivered',
      );
      this.logUndelivered(
        'push',
        event,
        `Expo receipt for surface ${surfaceOf.get(r.token) ?? 'unknown'}: ${r.reason}`,
      );
    }
    this.markDead(rejections.filter((r) => r.permanent));
  }

  private markDead(dead: { token: string; reason: string }[]): void {
    const removed = this.deps.registry.markPushDead(dead, this.now());
    if (removed > 0) {
      this.deps.logger.warn({ removed }, 'push: removed dead Expo push token(s) from the registry');
    }
  }

  /** Every connected computer surface: the desktop app's toast, a browser tab's web Notification. */
  private routeDesktop(event: NotifyEvent): void {
    const { needsYou: _internal, ...visible } = event;
    const wire: WireEvent = { ...visible, channel: 'desktop' };
    const allow = (surfaceId: string): boolean => this.allows(surfaceId, event);
    let count = 0;
    for (const kind of ['desktop', 'web'] as const)
      count += this.deps.connections.sendToKind(kind, wire, allow);
    this.deps.logger.info({ chatId: event.chatId, surfaces: count }, 'desktop notify routed');
  }

  private async routeSpeakers(event: NotifyEvent): Promise<void> {
    const reached = this.deps.announce
      ? await this.deps.announce({
          chatId: event.chatId,
          message: event.message,
          ...(event.deviceId ? { deviceId: event.deviceId } : {}),
        })
      : 0;
    if (reached > 0) {
      this.deps.logger.info({ chatId: event.chatId, devices: reached }, 'speakers notify spoken');
      return;
    }
    // Nothing in the house to say it on: the message still reaches the user.
    this.deps.logger.info(
      { chatId: event.chatId },
      'speakers notify: no device reachable; pushing',
    );
    await this.routePush(event);
  }

  private logUndelivered(channel: NotifyChannel, event: NotifyEvent, error: string): void {
    const path = join(this.deps.dataDir, 'undelivered.jsonl');
    const entry = { ts: this.now(), channel, chatId: event.chatId, message: event.message, error };
    try {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      this.deps.logger.error(
        { err: (err as Error).message, path },
        'failed to write undelivered.jsonl',
      );
    }
  }

  private now(): number {
    return this.deps.nowMs ? this.deps.nowMs() : Date.now();
  }
}
