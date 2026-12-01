// Notification router (group 11, spec/09).
//
// The host emits `notify` wire events upstream. The server is the
// canonical fanout point. Channel branches:
//
//   push      — Expo's push API. Suppressed if any surface heartbeat within
//               30s, unless priority='silent' or it is a call ring. 'urgent'
//               is suppressed like 'normal' — it differs only in its sound
//               (spec/09 § Reaching the user). Failures logged to
//               /data/undelivered.jsonl.
//   desktop   — forward `notify` wire event to all connected desktop surfaces.
//   speakers  — spoken on a connected voice device (device-control.ts picks
//               it: the named one, else the one used last, else all), or
//               pushed when no device is reachable.
//
// NO FALLBACKS:
//   - No push backend injected → fail loudly when channel='push' fires
// (server start-up does not pre-fail because notifications may never be used,
// but the first invocation of a channel without its dependency throws.)

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';
import type { NotificationLevel, NotifyActions, NotifyEvent, WireEvent } from '@patch/wire';
import type { PresenceTracker } from '../presence.js';
import type { Registry } from '../registry.js';
import type { WsHub } from '../ws-hub.js';
import { stripMarkdown } from './stripMarkdown.js';

export interface NotificationRouterDeps {
  logger: Logger;
  registry: Registry;
  presence: PresenceTracker;
  wsHub: WsHub;
  /** Where to land /data/undelivered.jsonl. */
  dataDir: string;
  /** Push backend — abstracts the Expo push API so tests can mock. */
  pushBackend?: PushBackend;
  /**
   * DEV/TEST-ONLY observer for the `speakers` channel. When set, every
   * speakers notify (e.g. an auto-routed Speakers-thread TTS reply) is recorded
   * before WS fanout, so the dev/test stack can assert TTS reached a device
   * even when no real voice-device surface is connected. Injected only by the
   * dev boot (app.ts, gated on PATCH_SPEAKERS_MOCK=1) — never in production.
   */
  speakersRecorder?: SpeakersTtsRecorder;
  /**
   * Speak an announcement on voice devices; returns how many it reached.
   * Unset, or 0 reached, and the notify is pushed instead (spec/09 § speakers).
   */
  announce?: (a: { chatId: string; message: string; deviceId?: string }) => number;
  /**
   * True while the chat is snoozed. A snoozed chat is silent on every channel
   * (spec/09 § Snoozed chats): nothing routed for it is delivered or replayed.
   */
  isChatSnoozed?: (chatId: string) => boolean;
  /**
   * How much one signed-in device is notified (Settings → Notifications). Unset,
   * or a device with no entry, reads as `all`.
   */
  deviceLevel?: (surfaceId: string) => NotificationLevel | undefined;
  /** Override clock. */
  nowMs?: () => number;
}

export interface PushBackend {
  /**
   * Send a push to a list of Expo push tokens. Throws on failure.
   *
   * `failed` is every token Expo rejected (logged to undelivered.jsonl).
   * `permanentlyRejected` is the subset whose rejection is permanent
   * (unregistered / malformed token) — the router prunes these from the
   * registry so they are never re-attempted (spec/09: no retry queue).
   */
  send(
    tokens: string[],
    payload: PushPayload,
  ): Promise<{
    delivered: number;
    failed: string[];
    permanentlyRejected: string[];
    /** Expo's error code (or message) per failed token, when it gave one. */
    reasons?: Record<string, string>;
  }>;
}

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  /** When true, the OS uses high-priority delivery. */
  urgent?: boolean;
  /** When true, it arrives with no sound and no vibration. */
  silent?: boolean;
  /**
   * When true, it plays the urgent sound instead of the ordinary one
   * (spec/09 § Reaching the user — urgent is normal with a more urgent sound).
   */
  urgentSound?: boolean;
}

export interface SpeakersTtsRecorder {
  /** Record a speakers-channel notify routed to a device. */
  record(entry: { ts: number; chatId: string; deviceId?: string; message: string }): void;
}

export interface RouteOptions {
  /**
   * Which surfaces count as "they'll see it anyway" for push suppression.
   *
   * `any` (default) is spec/09 § Presence heuristic as `patch_notify` obeys it.
   * `computer` narrows it to web/desktop, for the chat-completion notifier whose
   * whole point is reaching the phone when the user is away from the host —
   * the phone being in hand must not suppress it.
   *
   * `chat-open` is an agent's own `patch_notify`: it is held back only while
   * the user is looking at the chat that sent it (spec/09 § `### push`). Being
   * active elsewhere — another chat, another screen — does not hide it.
   *
   * Server-internal: deliberately NOT a field on `NotifyEvent`. It is a routing
   * decision this server makes, not something a surface has any use for —
   * putting it on the wire would publish an implementation detail. (It was also
   * once unsafe: before spec/03 § Forward compatibility, an older surface
   * rejected any frame carrying a field it did not know.)
   */
  /**
   * `none` is for a message that has already failed to reach the user another
   * way (a spoken alert with nowhere to speak): nothing holds it back.
   */
  suppressOn?: 'any' | 'computer' | 'chat-open' | 'none';

  /**
   * The agent itself chose to alert the user (`patch_notify`, `patch_ask_human`).
   * A snoozed chat is silent for everything Patch raises on its own, but the user
   * is not watching it, so what the agent deliberately sends is the only way they
   * hear from it: it is delivered despite the snooze.
   */
  agentSent?: boolean;

  /**
   * `desktop` channel only: skip a surface that already has `event.chatId`
   * focused (`chat.focus_change`) — it is already looking at the chat, so the
   * toast is spec/09 § Chat completion / § Waiting on you's own doorbell, not
   * one an agent asked for. Narrow and opt-in: those two callers set it, and
   * nothing else does — an agent's own `patch_notify` and a call ring
   * (`call-orchestrator.ts`) must reach every desktop surface regardless of
   * what is on screen, since those are asked for on purpose.
   */
  skipDesktopIfFocused?: boolean;
}

/**
 * Which pre-registered Android notification category (apps/mobile/src/lib/
 * notificationActions.ts) a push's `actions` should render under —
 * `'patch_reply'`/`'patch_permission'` are static (always present on the
 * phone from app boot); `'patch_dynamic'` carries a question's own option
 * text or `patch_notify`'s quickReplies, so it's only as fresh as the last
 * time this phone's JS rebuilt it.
 */
function categoryIdForActions(actions: NotifyActions): string {
  if (actions.kind === 'message') {
    return (actions.quickReplies?.length ?? 0) > 0 ? 'patch_dynamic' : 'patch_reply';
  }
  if (actions.kind === 'permission') return 'patch_permission';
  const options = actions.options;
  return options && options.length > 0 && options.length <= 3 ? 'patch_dynamic' : 'patch_reply';
}

/** Whether a notification is about something that needs the user, not just news. */
export function needsYou(event: NotifyEvent): boolean {
  return (
    event.needsYou === true ||
    event.priority === 'urgent' ||
    event.kind === 'call' ||
    event.kind === 'ask' ||
    event.kind === 'sign-in' ||
    event.kind === 'host-health' ||
    event.kind === 'signin-request'
  );
}

export class NotificationRouter {
  private readonly deps: NotificationRouterDeps;

  constructor(deps: NotificationRouterDeps) {
    this.deps = deps;
  }

  /** Whether the device on `surfaceId` has asked to hear about `event`. */
  private deviceAllows(surfaceId: string, event: NotifyEvent): boolean {
    const level = this.deps.deviceLevel?.(surfaceId) ?? 'all';
    return level === 'all' || (level === 'urgent' && needsYou(event));
  }

  /** Route an inbound `notify` event from the host. */
  async route(event: NotifyEvent, opts: RouteOptions = {}): Promise<void> {
    if (opts.agentSent !== true && this.deps.isChatSnoozed?.(event.chatId)) {
      this.deps.logger.info(
        { chatId: event.chatId, kind: event.kind },
        'notify dropped: chat is snoozed',
      );
      return;
    }
    // Urgent is the one rung that is never left to presence: the user asked to
    // be reached, so it goes to the computer and the phone both, even while
    // they are at one of them.
    //
    // An agent blocked on a person (`patch_ask_human`) is the same: the toast is
    // for a user at the desk, the push for one who has stepped away from it.
    if (!event.channel && (event.priority === 'urgent' || event.kind === 'ask')) {
      this.deps.logger.info(
        { chatId: event.chatId, kind: event.kind },
        'notify urgent or ask: desktop and push both',
      );
      await this.route({ ...event, channel: 'desktop' }, opts);
      await this.route({ ...event, channel: 'push' }, opts);
      return;
    }
    // No channel means the agent said only what it had to say and how much it
    // matters, which is all it can know. Where that lands is a fact about where
    // the user is: at a computer, the toast is in front of him and a push would
    // be a second copy of it; away from one, the phone is the only thing there.
    const channel = event.channel ?? this.routeFor(event);
    const routed: NotifyEvent = event.channel ? event : { ...event, channel };
    const log = this.deps.logger.child({ chatId: event.chatId, channel, routed: !event.channel });
    try {
      switch (channel) {
        case 'push':
          // Sent to the phone because nobody is at a computer: the phone is the
          // one place left, so the app being open on it holds nothing back (it
          // shows as a banner over the app). Only the caller's own rule applies.
          await this.routePush(routed, opts.suppressOn ?? (event.channel ? 'any' : 'none'));
          break;
        case 'desktop':
          this.routeDesktop(
            routed,
            event.priority !== 'urgent' &&
              event.kind !== 'ask' &&
              (opts.skipDesktopIfFocused ?? opts.suppressOn === 'chat-open'),
          );
          break;
        case 'speakers':
          await this.routeSpeakers(routed, opts.suppressOn ?? 'any');
          break;
      }
    } catch (err) {
      log.error({ err: (err as Error).message }, 'notify routing failed');
      this.logUndelivered({
        ts: this.now(),
        // The channel it was actually routed to, not the one it arrived with:
        // an undelivered line that says "channel: undefined" cannot be chased.
        channel,
        chatId: event.chatId,
        message: event.message,
        error: (err as Error).message,
      });
      throw err;
    }
  }

  /**
   * Desktop when he is at a computer, phone when he is not — for every rung.
   * Urgent is normal with a more urgent sound, not a different destination.
   */
  private routeFor(event: NotifyEvent): 'desktop' | 'push' {
    const account = this.deps.registry.getAccount();
    if (!account) return 'push';
    const computers = this.deps.presence.computers(account.accountId, this.now());
    const channel = this.computerWillShow(account.accountId, event) ? 'desktop' : 'push';
    // spec/09 § Presence heuristic — a decision is logged with what it rested on.
    this.deps.logger.info({ channel, computers }, 'notify routed by presence');
    return channel;
  }

  /**
   * True when the user is at a computer that will show `event`. A computer whose
   * notifications are turned off for it (Settings → Notifications) shows
   * nothing, so being at it is no reason to keep the phone quiet.
   */
  private computerWillShow(accountId: string, event: NotifyEvent): boolean {
    return this.deps.presence
      .computers(accountId, this.now())
      .some((c) => c.state === 'active' && this.deviceAllows(c.surfaceId, event));
  }

  private async routePush(
    event: NotifyEvent,
    suppressOn: 'any' | 'computer' | 'chat-open' | 'none',
  ): Promise<void> {
    const account = this.deps.registry.getAccount();
    if (!account) {
      throw new Error('push: no account bootstrapped');
    }
    if (!this.deps.pushBackend) {
      // NO FALLBACK — fail loudly per spec/09 + group 11 constraint.
      throw new Error('push: no push backend configured (inject pushBackend)');
    }
    // Suppression: the user being at a computer (or on the phone app) suppresses an ordinary push,
    // because the user is already somewhere the chat is visible. Which surfaces
    // count is the caller's call (see RouteOptions).
    //
    // The three levels are the agent's decision, not ours -- we only carry out
    // what each one means. 'urgent' and a call ring go through regardless of
    // presence: the user asked to be reached, even with the chat open. 'silent' is never suppressed, which reads backwards until you
    // see what it is for: it
    // makes no sound and asks for nothing now, so its whole value is being
    // there on the phone the next time the user looks. Suppressing it would
    // delete it rather than defer it.
    const isUrgent = event.priority === 'urgent' || event.kind === 'call';
    const isCall = event.kind === 'call';
    const isSilent = event.priority === 'silent';
    const atComputer = (): boolean => this.computerWillShow(account.accountId, event);
    const active =
      suppressOn === 'none'
        ? false
        : suppressOn === 'chat-open'
          ? this.deps.presence.isChatOpen(account.accountId, event.chatId, this.now())
          : suppressOn === 'computer'
            ? atComputer()
            : atComputer() || this.deps.presence.isPhoneActive(account.accountId, this.now());
    // A blocked-on-you ask is held back by nothing: dropping it for presence is
    // how `patch_ask_human` returned ok and the phone never buzzed.
    if (!isUrgent && !isSilent && event.kind !== 'ask' && active) {
      this.deps.logger.info(
        {
          chatId: event.chatId,
          suppressOn,
          computers: this.deps.presence.computers(account.accountId, this.now()),
        },
        'push suppressed: user is at a computer or has Patch open on the phone',
      );
      return;
    }
    const records = this.deps.registry.listPushTokenRecords(account.accountId);
    const tokens = [
      ...new Set(records.filter((r) => this.deviceAllows(r.surfaceId, event)).map((r) => r.token)),
    ];
    if (tokens.length === 0 && records.length > 0) {
      this.deps.logger.info(
        { chatId: event.chatId },
        'push: every registered device has turned this notification off',
      );
      return;
    }
    if (tokens.length === 0) {
      this.logUndelivered({
        ts: this.now(),
        channel: 'push',
        chatId: event.chatId,
        message: event.message,
        error: 'no push tokens registered',
      });
      return;
    }
    const data: Record<string, string> = { chatId: event.chatId };
    if (event.kind) data['kind'] = event.kind;
    if (event.callId) data['callId'] = event.callId;
    if (event.autoAnswer === true) data['autoAnswer'] = 'true';
    if (event.deepLink) data['deepLink'] = event.deepLink;
    // spec/09 § Notification actions — Expo/FCM data values are strings
    // only, so the whole object travels as one JSON string the phone parses
    // back out (apps/mobile/src/lib/notificationActions.ts). `categoryId` is
    // the separate key Android's OWN notification builder reads to attach
    // action buttons to a remote push it displays itself — it looks the
    // category up from its on-device store, built at app-boot time
    // (`registerNotificationCategories`/`registerDynamicCategoryIfNeeded`),
    // entirely independently of the JS side having run for THIS push. Mirrors
    // `categoryIdentifierFor` (apps/mobile/src/lib/notificationActions.ts) —
    // deliberately duplicated, same convention as that module's own header.
    if (event.actions) {
      data['actions'] = JSON.stringify(event.actions);
      data['categoryId'] = categoryIdForActions(event.actions);
    }
    const payload: PushPayload = {
      title: event.kind === 'call' ? 'Patch is calling' : 'Patch',
      // The OS notification tray renders the body verbatim, not as markdown —
      // flatten it so `**x**` etc. don't show as literal syntax.
      body: stripMarkdown(event.message),
      data,
      urgent: isUrgent,
      silent: isSilent,
      urgentSound: event.priority === 'urgent' && !isCall,
    };
    const result = await this.deps.pushBackend.send(tokens, payload);
    // Success audit line — emit whenever Expo accepted at least one token, so a
    // daemon-originated patch_notify's ok:true is auditable end-to-end (the OS
    // push surface actually received it). Per-token failures are still
    // logged/appended below.
    if (result.delivered > 0) {
      this.deps.logger.info(
        { chatId: event.chatId, tokens: result.delivered, urgent: isUrgent, silent: isSilent },
        'push notify delivered',
      );
    }
    // Prune permanently-dead tokens BEFORE logging, so a subsequent push neither
    // re-attempts them nor re-logs an 'Expo rejected' entry (spec/09: no retry
    // queue; a stale/unregistered token must not re-fail on every push).
    if (result.permanentlyRejected.length > 0) {
      const removed = this.deps.registry.removePushTokens(result.permanentlyRejected);
      this.deps.logger.info(
        { removed, tokens: result.permanentlyRejected.length },
        'push: pruned permanently-rejected Expo push token(s) from registry',
      );
    }
    if (result.failed.length > 0) {
      // Per spec/09: "Expo push errors logged to /data/undelivered.jsonl." A
      // real Expo push send resolves with per-token failures (e.g. a
      // stale/unregistered token) rather than throwing, so the catch in
      // route() does not see these — log each rejected token here. NO
      // FALLBACK / NO retry.
      this.deps.logger.warn(
        { failed: result.failed.length, delivered: result.delivered },
        'push: partial failure',
      );
      this.logUndelivered({
        ts: this.now(),
        channel: 'push',
        chatId: event.chatId,
        message: event.message,
        error: `Expo push rejected ${result.failed.length} token(s): ${result.failed
          .map((t) => (result.reasons?.[t] ? `${t} (${result.reasons[t]})` : t))
          .join(', ')}`,
      });
    }
  }

  private routeDesktop(event: NotifyEvent, skipIfFocused: boolean): void {
    // Fanout to every connected computer surface — the desktop app (native
    // toast) and a browser tab (web Notification) — except, when opted in, one
    // that already has this chat focused (RouteOptions.skipDesktopIfFocused).
    const { needsYou: _internal, ...visible } = event;
    const wire: WireEvent = visible;
    const allow = (surfaceId: string): boolean => this.deviceAllows(surfaceId, event);
    let count = 0;
    for (const kind of ['desktop', 'web'] as const) {
      count += skipIfFocused
        ? this.deps.wsHub.sendToKindUnlessFocused(kind, event.chatId, wire, allow)
        : this.deps.wsHub.sendToKind(kind, wire, allow);
    }
    if (count === 0) {
      this.deps.logger.info(
        { chatId: event.chatId, skipIfFocused },
        'desktop: no desktop surfaces connected, or all already have this chat focused',
      );
    } else {
      this.deps.logger.info({ chatId: event.chatId, surfaces: count }, 'desktop notify routed');
    }
  }

  private async routeSpeakers(
    event: NotifyEvent,
    suppressOn: 'any' | 'computer' | 'chat-open' | 'none',
  ): Promise<void> {
    // DEV/TEST observability seam (no-op in production — recorder is undefined
    // unless the dev boot injected it).
    if (this.deps.speakersRecorder) {
      this.deps.speakersRecorder.record({
        ts: this.now(),
        chatId: event.chatId,
        ...(event.deviceId ? { deviceId: event.deviceId } : {}),
        message: event.message,
      });
    }
    const reached = this.deps.announce
      ? this.deps.announce({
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
    await this.routePush({ ...event, channel: 'push' }, suppressOn);
  }

  private logUndelivered(entry: {
    ts: number;
    channel: string;
    chatId: string;
    message: string;
    error: string;
  }): void {
    const path = join(this.deps.dataDir, 'undelivered.jsonl');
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
