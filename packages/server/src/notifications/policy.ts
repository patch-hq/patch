// What a notification is allowed to do (spec/09 § Reaching the user). Pure
// functions of the event; the router does the delivering.

import {
  stripMarkdown,
  type NotificationLevel,
  type NotifyActions,
  type NotifyEvent,
} from '@patch/wire';

export type PushSound = 'urgent' | 'question' | 'timer';

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  /** When true, the OS uses high-priority delivery. */
  urgent?: boolean;
  /** When true, it arrives with no sound and no vibration. */
  silent?: boolean;
  /** The sound it plays instead of the ordinary one. */
  sound?: PushSound;
  /**
   * Nothing for the OS to draw: the data alone, so the app's own receiver runs
   * even when the app is not. An agent's call goes this way to a phone that
   * rings it natively (spec/09 § `patch_call`).
   */
  dataOnly?: boolean;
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

/**
 * Urgent notifications, call rings and a blocked-on-a-person ask are for the
 * user wherever they are: every device shows them, and no device drops one
 * because the chat is on screen.
 */
export function reachesEveryDevice(event: NotifyEvent): boolean {
  return event.priority === 'urgent' || event.kind === 'call' || event.kind === 'ask';
}

/** Whether the device at `level` has asked to hear about `event`. */
export function deviceAllows(level: NotificationLevel | undefined, event: NotifyEvent): boolean {
  return level === undefined || level === 'all' || (level === 'urgent' && needsYou(event));
}

/**
 * Which pre-registered Android notification category (apps/mobile/src/lib/
 * notificationActions.ts) a push's `actions` should render under. Mirrors
 * `categoryIdentifierFor` there.
 */
function categoryIdForActions(actions: NotifyActions): string {
  if (actions.kind === 'message') {
    return (actions.quickReplies?.length ?? 0) > 0 ? 'patch_dynamic' : 'patch_reply';
  }
  if (actions.kind === 'permission') return 'patch_permission';
  const options = actions.options;
  return options && options.length > 0 && options.length <= 3 ? 'patch_dynamic' : 'patch_reply';
}

/**
 * The push for `event`. Expo/FCM data values are strings only, so `actions`
 * travels as one JSON string; `priority` lets the phone apply its own on-screen
 * rule (urgent always shows).
 */
/**
 * The ring for a phone that rings an agent's call natively: data only, so its
 * push receiver rings with the app closed, carrying the title and reason the
 * visible push would have shown.
 */
export function nativeRingPayload(event: NotifyEvent): PushPayload {
  const shown = pushPayload(event);
  return {
    ...shown,
    data: { ...shown.data, title: shown.title, reason: shown.body },
    dataOnly: true,
  };
}

/** Whether a push rings natively on a phone that can: an agent's call it is not answering on its own. */
export function ringsNatively(event: NotifyEvent): boolean {
  return event.kind === 'call' && event.autoAnswer !== true;
}

export function pushPayload(event: NotifyEvent): PushPayload {
  const data: Record<string, string> = { chatId: event.chatId };
  if (event.kind) data['kind'] = event.kind;
  if (event.priority) data['priority'] = event.priority;
  if (event.callId) data['callId'] = event.callId;
  if (event.autoAnswer === true) data['autoAnswer'] = 'true';
  if (event.callerName) data['callerName'] = event.callerName;
  if (event.deepLink) data['deepLink'] = event.deepLink;
  if (event.hostId) data['hostId'] = event.hostId;
  if (event.reportId) data['reportId'] = event.reportId;
  if (event.cardId) data['cardId'] = event.cardId;
  if (event.actions) {
    data['actions'] = JSON.stringify(event.actions);
    data['categoryId'] = categoryIdForActions(event.actions);
  }
  const isCall = event.kind === 'call';
  const sound: PushSound | undefined = isCall
    ? undefined
    : event.priority === 'urgent'
      ? 'urgent'
      : event.kind === 'ask'
        ? 'question'
        : undefined;
  return {
    title: isCall ? 'Patch is calling' : 'Patch',
    // The OS tray renders the body verbatim, not as markdown.
    body: stripMarkdown(event.message),
    data,
    urgent: event.priority === 'urgent' || isCall,
    silent: event.priority === 'silent',
    ...(sound ? { sound } : {}),
  };
}
