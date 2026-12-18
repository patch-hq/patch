// Expo push backend (group 11) — posts to Expo's push API. No server
// credential: the FCM V1 service-account key that actually reaches Android
// devices is uploaded once to the EAS project by the app publisher (Expo
// holds it, not this server), so a self-hosted server needs nothing in its
// own env to wake the phone.

import type { PushPayload, PushSound } from './policy.js';
import type { PushBackend, PushRejection, PushSendResult } from './router.js';

/**
 * The Android channel and bundled sound an urgent push plays (spec/09 §
 * Reaching the user). Both are created by the app
 * (`apps/mobile/src/lib/push.ts`, `app.config.ts` `sounds`); a phone on an
 * APK that predates them shows the push on its default channel with the
 * ordinary sound.
 */
export const URGENT_CHANNEL_ID = 'patch_urgent_alert';
export const URGENT_SOUND = 'patch_urgent';
export const QUESTION_CHANNEL_ID = 'patch_question';
export const QUESTION_SOUND = 'patch_question';

const SOUND_CHANNELS: Record<PushSound, string> = {
  urgent: URGENT_CHANNEL_ID,
  question: QUESTION_CHANNEL_ID,
};

/** The app's channel for an ordinary push: heads-up, default sound (`apps/mobile/src/lib/push.ts`). */
export const MESSAGES_CHANNEL_ID = 'patch_messages';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

/** Expo's documented cap on ids per receipts request. */
const MAX_RECEIPT_IDS_PER_REQUEST = 1000;

/** How long after sending Expo is given to have receipts ready; one retry after the same wait. */
const DEFAULT_RECEIPT_DELAY_MS = 10_000;

/** Expo errors that no retry can fix: the token's FCM registration is gone or its project credentials are wrong. */
const PERMANENT_ERRORS: ReadonlySet<string> = new Set([
  'DeviceNotRegistered',
  'InvalidCredentials',
]);

/** Expo's documented cap on messages per request — chunk anything larger. */
const MAX_MESSAGES_PER_REQUEST = 100;

interface ExpoPushMessage {
  to: string;
  title?: string;
  body?: string;
  data?: Record<string, string>;
  priority?: 'default' | 'high';
  channelId?: string;
  categoryId?: string;
  sound?: 'default' | null;
}

interface ExpoReceipt {
  status: 'ok' | 'error';
  message?: string;
  details?: { error?: string };
}

interface ExpoPushTicket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

function rejectionOf(
  token: string,
  item: { message?: string; details?: { error?: string } },
): PushRejection {
  const code = item.details?.error;
  return {
    token,
    reason: code ?? item.message ?? 'no reason given',
    permanent: code !== undefined && PERMANENT_ERRORS.has(code),
  };
}

/**
 * Expo-push-API-backed PushBackend. One HTTP call per chunk of up to 100
 * tokens — no SDK, no client to construct, no credential. Accepting a push
 * only means Expo queued it: whether FCM took it is in the receipt, which this
 * backend fetches after sending (spec/09 § Delivery failure).
 */
export class ExpoPushBackend implements PushBackend {
  private readonly fetchImpl: typeof fetch;
  private readonly receiptDelayMs: number;

  constructor(opts: { fetchImpl?: typeof fetch; receiptDelayMs?: number } = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.receiptDelayMs = opts.receiptDelayMs ?? DEFAULT_RECEIPT_DELAY_MS;
  }

  async send(tokens: string[], payload: PushPayload): Promise<PushSendResult> {
    if (tokens.length === 0)
      return { delivered: 0, failed: [], permanentlyRejected: [], reasons: {} };

    // The channel is what actually decides whether an Android notification
    // makes a noise, so a silent push cannot buzz whatever its priority.
    // `priority` decides whether the phone is woken at all: a 'default' FCM
    // message is held for the next Doze maintenance window, which is exactly
    // when the user is away from the computer and the phone is idle in a
    // pocket. Every rung therefore goes at 'high'.
    const channelFields: Pick<ExpoPushMessage, 'channelId' | 'sound'> = payload.silent
      ? { channelId: 'patch_quiet', sound: null }
      : payload.sound
        ? { channelId: SOUND_CHANNELS[payload.sound], sound: 'default' }
        : { channelId: MESSAGES_CHANNEL_ID };

    let delivered = 0;
    const failed: string[] = [];
    const permanentlyRejected: string[] = [];
    const reasons: Record<string, string> = {};
    const awaitingReceipt = new Map<string, string>();

    for (let i = 0; i < tokens.length; i += MAX_MESSAGES_PER_REQUEST) {
      const chunk = tokens.slice(i, i + MAX_MESSAGES_PER_REQUEST);
      const messages: ExpoPushMessage[] = chunk.map((to) =>
        payload.dataOnly
          ? // Data only: nothing for the OS to draw, so the app's receiver runs (policy.ts nativeRingPayload).
            { to, data: payload.data ?? {}, priority: 'high' as const }
          : {
              to,
              title: payload.title,
              body: payload.body,
              // `channelId` also rides in data so the phone can re-present the push on
              // the same channel when it has to redraw it (dynamic action buttons).
              ...(payload.data
                ? {
                    data: {
                      ...payload.data,
                      ...(channelFields.channelId ? { channelId: channelFields.channelId } : {}),
                    },
                  }
                : {}),
              // Expo reads the action-button category from the message's own field;
              // inside `data` it only reaches the app's JS, never the OS's builder.
              ...(payload.data?.['categoryId'] ? { categoryId: payload.data['categoryId'] } : {}),
              priority: 'high',
              ...channelFields,
            },
      );
      const res = await this.fetchImpl(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(messages),
      });
      if (!res.ok) {
        throw new Error(`Expo push API returned ${res.status}: ${await res.text()}`);
      }
      const body = (await res.json()) as { data?: ExpoPushTicket[] };
      const tickets = body.data ?? [];
      tickets.forEach((ticket, idx) => {
        const token = chunk[idx];
        if (!token) return;
        if (ticket.status === 'ok') {
          delivered += 1;
          if (ticket.id) awaitingReceipt.set(ticket.id, token);
          return;
        }
        failed.push(token);
        const rejection = rejectionOf(token, ticket);
        reasons[token] = rejection.reason;
        if (rejection.permanent) permanentlyRejected.push(token);
      });
    }
    return {
      delivered,
      failed,
      permanentlyRejected,
      reasons,
      ...(awaitingReceipt.size > 0 ? { receipts: this.collectReceipts(awaitingReceipt) } : {}),
    };
  }

  /**
   * The tokens whose push Expo accepted but could not hand on. Receipts are not
   * ready the instant a ticket is issued, so ask after a delay and once more for
   * any still missing; a receipt that never appears is reported as such.
   */
  private async collectReceipts(awaiting: Map<string, string>): Promise<PushRejection[]> {
    const rejections: PushRejection[] = [];
    for (let attempt = 0; attempt < 2 && awaiting.size > 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, this.receiptDelayMs).unref());
      const receipts = await this.fetchReceipts([...awaiting.keys()]);
      for (const [id, receipt] of Object.entries(receipts)) {
        const token = awaiting.get(id);
        if (token === undefined) continue;
        awaiting.delete(id);
        if (receipt.status === 'error') rejections.push(rejectionOf(token, receipt));
      }
    }
    for (const token of awaiting.values()) {
      rejections.push({ token, reason: 'receipt not available from Expo', permanent: false });
    }
    return rejections;
  }

  private async fetchReceipts(ids: string[]): Promise<Record<string, ExpoReceipt>> {
    const found: Record<string, ExpoReceipt> = {};
    for (let i = 0; i < ids.length; i += MAX_RECEIPT_IDS_PER_REQUEST) {
      const res = await this.fetchImpl(EXPO_RECEIPTS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ids: ids.slice(i, i + MAX_RECEIPT_IDS_PER_REQUEST) }),
      });
      if (!res.ok) {
        throw new Error(`Expo receipts API returned ${res.status}: ${await res.text()}`);
      }
      const body = (await res.json()) as { data?: Record<string, ExpoReceipt> };
      Object.assign(found, body.data ?? {});
    }
    return found;
  }
}

/**
 * A data-only push: nothing is shown, the app's background notification task
 * receives `data` (spec/05 § Handover). High priority, as a 'default' message
 * waits for the next Doze window — the phone would be opened before it lands.
 */
export async function sendExpoData(
  tokens: string[],
  data: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ failed: string[] }> {
  const failed: string[] = [];
  for (let i = 0; i < tokens.length; i += MAX_MESSAGES_PER_REQUEST) {
    const chunk = tokens.slice(i, i + MAX_MESSAGES_PER_REQUEST);
    const res = await fetchImpl(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(chunk.map((to) => ({ to, data, priority: 'high' }))),
    });
    if (!res.ok) throw new Error(`Expo push API returned ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { data?: ExpoPushTicket[] };
    (body.data ?? []).forEach((t, idx) => {
      if (t.status !== 'ok' && chunk[idx]) failed.push(chunk[idx]);
    });
  }
  return { failed };
}
