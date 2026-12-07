// What a notification is allowed to do (spec/09 § Reaching the user). Pure
// functions of the event and of where the user is; the router does the
// delivering.

import type { NotificationLevel, NotifyActions, NotifyChannel, NotifyEvent } from '@patch/wire';
import { stripMarkdown } from './stripMarkdown.js';

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  /** When true, the OS uses high-priority delivery. */
  urgent?: boolean;
  /** When true, it arrives with no sound and no vibration. */
  silent?: boolean;
  /** When true, it plays the urgent sound instead of the ordinary one. */
  urgentSound?: boolean;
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
 * Where an event with no channel of its own goes: everywhere when it reaches
 * every device, otherwise only where the user is.
 */
export function channelsFor(event: NotifyEvent, atComputer: boolean): NotifyChannel[] {
  if (event.channel) return [event.channel];
  if (reachesEveryDevice(event)) return ['desktop', 'push'];
  return [atComputer ? 'desktop' : 'push'];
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
export function pushPayload(event: NotifyEvent): PushPayload {
  const data: Record<string, string> = { chatId: event.chatId };
  if (event.kind) data['kind'] = event.kind;
  if (event.priority) data['priority'] = event.priority;
  if (event.callId) data['callId'] = event.callId;
  if (event.autoAnswer === true) data['autoAnswer'] = 'true';
  if (event.deepLink) data['deepLink'] = event.deepLink;
  if (event.hostId) data['hostId'] = event.hostId;
  if (event.actions) {
    data['actions'] = JSON.stringify(event.actions);
    data['categoryId'] = categoryIdForActions(event.actions);
  }
  const isCall = event.kind === 'call';
  return {
    title: isCall ? 'Patch is calling' : 'Patch',
    // The OS tray renders the body verbatim, not as markdown.
    body: stripMarkdown(event.message),
    data,
    urgent: event.priority === 'urgent' || isCall,
    silent: event.priority === 'silent',
    urgentSound: event.priority === 'urgent' && !isCall,
  };
}
