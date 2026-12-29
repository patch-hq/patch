import { type TimerRequest, type WaitingAsk } from '@patch/wire';
import { request } from '../request.js';

/** spec/14 § Batch mode — the check-in choice `Batch` offers. */
export type BatchCheckInChoice = { type: 'time'; minutes: 15 | 20 | 30 } | { type: 'all-done' };

export interface BatchResponse {
  batch: BatchRecord | null;
  carryover: string[];
}

export interface BatchRecord {
  id: string;
  startedAt: number;
  checkIn: BatchCheckInChoice;
  checkInAt: number;
  members: string[];
  checkedIn: boolean;
  openedMemberIds: string[];
}

/** spec/09 § bell — one agent-sent notification. */
export interface NotificationEntry {
  id: string;
  /** Absent on a job-failure or host-update entry. */
  chatId?: string;
  /** A job-failure entry: the job and the `ts` of the failed run. */
  jobId?: string;
  runTs?: number;
  /** A host-update entry: the host it is about. */
  hostId?: string;
  /** An ask's entry: the decision card Open chat opens. */
  cardId?: string;
  message: string;
  importance: 'silent' | 'normal' | 'urgent';
  deepLink?: string;
  sentAt: number;
  readAt: number | null;
}

export interface NotificationsResponse {
  items: NotificationEntry[];
  unread: number;
}

export const glanceApi = {
  /** spec/16 § Timers and alarms — pause, resume, add time, rename or cancel one; the answer is a sentence. */
  timerAction: (req: TimerRequest) =>
    request<{ ok: true; message: string }>('/api/timers', { method: 'POST', body: req }),
  /** spec/16 § Glance cards — dismiss one; it goes from every screen and app. */
  dismissCard: (id: string) =>
    request<{ ok: true }>(`/api/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // spec/14 § Batch mode — one account-wide batch, held server-side.
  getBatch: () => request<BatchResponse>('/api/batch'),
  startBatch: (checkIn: BatchCheckInChoice) =>
    request<BatchResponse>('/api/batch/start', { method: 'POST', body: { checkIn } }),
  removeBatchMember: (chatId: string) =>
    request<BatchResponse>(`/api/batch/members/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    }),
  endBatch: () => request<BatchResponse>('/api/batch/end', { method: 'POST', repeatable: true }),
  checkInBatchNow: () => request<BatchResponse>('/api/batch/check-in-now', { method: 'POST' }),
  markBatchOpened: (chatId: string) =>
    request<BatchResponse>('/api/batch/opened', {
      method: 'POST',
      repeatable: true,
      body: { chatId },
    }),
  /** spec/09 § Waiting on you — what each chat that needs the user is asking. */
  getWaitingAsks: () => request<{ asks: WaitingAsk[] }>('/api/chats/asks'),
  // spec/09 § bell — what agents sent, with read state.
  getNotifications: () => request<NotificationsResponse>('/api/notifications'),
  markNotificationsRead: (target: { ids: string[] } | { all: true }) =>
    request<NotificationsResponse>('/api/notifications/read', {
      method: 'POST',
      repeatable: true,
      body: target,
    }),
};
