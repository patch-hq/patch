// Background delivery for a notification action (spec/09 § Notification
// actions) — Reply / Approve / Deny / a question's option buttons, all
// answered from a tap that must not assume the app is foregrounded or that
// its normal WS singleton is connected.
//
// Mirrors `widgets/widgetActions.ts`'s own short-lived socket (same reason:
// a background tap has no guarantee of a live connection to reuse) rather
// than importing it — that module discovers its `requestId` via replay
// because a widget redraw never carried one; every notification here already
// has its `requestId` on the push's own `data`, so there is nothing to
// discover and the two call shapes diverge enough that sharing would mean a
// parameter neither caller needs.

import { answerChallenge } from '@patch/client';
import { helloFrame } from './hello';
import { loadCredential } from './credential';
import { signWithDeviceKey } from './deviceKey';
import { wsUrl } from '../config';

/** How long to wait for the host's ack before giving up. */
const NOTIFICATION_DELIVERY_TIMEOUT_MS = 8_000;

interface NotificationDeliveryOptions {
  createWebSocket?: (url: string) => WebSocket;
  timeoutMs?: number;
}

/** `refused`: the server will not take this answer from a notification, however often it is sent. */
export type NotificationDeliveryResult = 'sent' | 'failed' | 'refused';

/**
 * Opens one short-lived socket, sends `hello` then `frame`, waits for
 * `isAck` to recognise a reply, and closes. Shared plumbing for every
 * background-delivery function below.
 */
function sendAndAwaitAck(
  frame: Record<string, unknown>,
  isAck: (msg: Record<string, unknown>) => boolean,
  options: NotificationDeliveryOptions,
  isRefusal: (msg: Record<string, unknown>) => boolean = () => false,
): Promise<NotificationDeliveryResult> {
  const cred = loadCredential();
  if (!cred) {
    throw new Error('notificationDelivery: this device is not linked yet');
  }
  const createWebSocket = options.createWebSocket ?? ((url: string) => new WebSocket(url));
  const timeoutMs = options.timeoutMs ?? NOTIFICATION_DELIVERY_TIMEOUT_MS;
  const ws = createWebSocket(wsUrl());

  return new Promise<NotificationDeliveryResult>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => settle('failed'), timeoutMs);

    function close(): void {
      try {
        ws.close();
      } catch {
        // Already closed/closing — nothing left to do.
      }
    }

    function settle(result: NotificationDeliveryResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      close();
      resolve(result);
    }

    ws.onopen = (): void => {
      ws.send(JSON.stringify(helloFrame(cred)));
      ws.send(JSON.stringify(frame));
    };
    ws.onmessage = (evt: { data: unknown }): void => {
      if (typeof evt.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(evt.data);
      } catch {
        return;
      }
      if (typeof parsed !== 'object' || parsed === null) return;
      const msg = parsed as Record<string, unknown>;
      if (msg['type'] === 'auth.challenge') {
        void answerChallenge(cred, msg['challenge'] as string, signWithDeviceKey).then((answer) => {
          if (!settled) ws.send(JSON.stringify(answer));
        });
      } else if (isAck(msg)) settle('sent');
      else if (isRefusal(msg)) settle('refused');
    };
    ws.onerror = (): void => settle('failed');
    ws.onclose = (): void => settle('failed');
  });
}

/** A fresh id for one reply typed on a notification. */
function newReplyLocalId(): string {
  return `notif-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Reply text, sent as an ordinary `chat.input` (spec/12 § Guaranteed input delivery). */
export async function sendBackgroundChatInput(
  chatId: string,
  text: string,
  options: NotificationDeliveryOptions & {
    /**
     * The message's id. A retry of the same reply passes the id its first
     * attempt used: the host takes a message once per `(chatId, localId)`, so
     * a first attempt that did arrive (only its ack was late) is not run again.
     */
    localId?: string;
    /** A restricted run wrote the text, so the turn it starts is restricted. */
    restricted?: true;
  } = {},
): Promise<NotificationDeliveryResult> {
  const localId = options.localId ?? newReplyLocalId();
  return sendAndAwaitAck(
    {
      type: 'chat.input',
      chatId,
      message: text,
      localId,
      ...(options.restricted ? { restricted: true } : {}),
    },
    (msg) =>
      (msg['type'] === 'chat.input_ack' || msg['type'] === 'chat.queued') &&
      msg['chatId'] === chatId &&
      msg['localId'] === localId,
    options,
  );
}

/**
 * An answer to a pending request. Carries `chatId` so the server relays it to
 * the chat's OWNING host, and `notice`, the words of the notification it was
 * given on, which the server checks against what it says of that request.
 */
function answerRequest(
  request: { chatId: string; requestId: string; notice: string },
  answer: Record<string, unknown>,
  options: NotificationDeliveryOptions,
): Promise<NotificationDeliveryResult> {
  return sendAndAwaitAck(
    { type: 'chat.permission_response', ...request, ...answer },
    (msg) => msg['type'] === 'chat.permission_response' && msg['requestId'] === request.requestId,
    options,
    (msg) =>
      msg['type'] === 'chat.error' &&
      msg['chatId'] === request.chatId &&
      (msg['error'] as { code?: unknown }).code === 'forbidden',
  );
}

/** Approve/Deny a pending tool-approval permission request. */
export async function sendBackgroundPermissionDecision(
  chatId: string,
  requestId: string,
  decision: 'approve' | 'deny',
  notice: string,
  options: NotificationDeliveryOptions = {},
): Promise<NotificationDeliveryResult> {
  return answerRequest(
    { chatId, requestId, notice },
    { approve: decision === 'approve', decision },
    options,
  );
}

/**
 * Answer an `AskUserQuestion` — an option button's label, or the Reply
 * fallback's typed text — via `approve_with_edits` (spec/03 § Answering with
 * content), same wire shape the in-app QuestionCard uses
 * (`app/widget-reply.tsx`).
 */
export async function sendBackgroundQuestionAnswer(
  chatId: string,
  requestId: string,
  questionText: string,
  answer: string,
  notice: string,
  options: NotificationDeliveryOptions = {},
): Promise<NotificationDeliveryResult> {
  return answerRequest(
    { chatId, requestId, notice },
    {
      approve: true,
      decision: 'approve_with_edits',
      editedNewString: JSON.stringify({ [questionText]: answer }),
    },
    options,
  );
}
