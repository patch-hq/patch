// The one record a fire is, from the moment it is taken until it settles. A
// finished fire is deleted: the run log is the history.

import type { ChatSpawnRequestEvent, JobExecRequestEvent, JobSource } from '@patch/wire';
import { execFireKey } from './build.js';
import type { RunTrigger } from './outcomes.js';
import type { JobAction } from './types.js';

export type FireState =
  /** Outside the job's run window. */
  | 'held'
  /** Waiting for a concurrency slot in its scope. */
  | 'queued'
  /** A slot is free, but the host is away or its backlog budget is spent. */
  | 'waiting_host'
  /** An input for a chat whose creation is still in flight: it goes when the host says the chat exists. */
  | 'waiting_chat'
  /** Handed to the host, no answer yet. */
  | 'sent'
  /** The host answered and the chat is working; the fire holds its slot. */
  | 'running'
  /** A script nobody answered, still listening for a late result. */
  | 'unanswered';

/** Where each state may go next. Settling a fire deletes it, so that is not a transition. */
export const TRANSITIONS: Record<FireState, readonly FireState[]> = {
  held: [],
  queued: ['sent', 'waiting_chat'],
  waiting_host: ['sent', 'queued', 'waiting_chat'],
  waiting_chat: ['sent'],
  /** Into itself or `waiting_chat` when the host no longer has the chat, and it goes again to make it. */
  sent: ['sent', 'waiting_chat', 'running', 'unanswered'],
  running: ['unanswered'],
  unanswered: [],
};

/** What a chat is created with. Only a fire that spawns reads it. */
export type CreateChat = Pick<
  ChatSpawnRequestEvent,
  'model' | 'hidden' | 'permissionMode' | 'preferredAccountId' | 'disabledTools' | 'goals' | 'loop'
>;

/**
 * What a fire delivers and to whom. The wire event is built from this when the fire is
 * sent, so whether a `continue` spawns its chat or messages it is decided there.
 */
export type Delivery =
  | {
      kind: 'chat';
      actionType: JobAction['type'];
      hostId: string | null;
      folder?: string;
      chatId: string;
      localId: string;
      message: string;
      source: JobSource;
      /** Present when the fire may need to create its chat. */
      create?: CreateChat;
      /** The fire always creates its chat (a `spawn` action). */
      mustCreate?: true;
      /** The job's stored model on a `continue`, which the chat is switched to. */
      model?: string;
      /** The connected app's item its chat is for. */
      appItem?: { app: string; id: string; title: string };
      /** What it was sent as, once it has been. */
      sentAs?: 'spawn' | 'input';
    }
  | {
      kind: 'exec';
      hostId: string | null;
      folder?: string;
      /** Bounds the script's own run; the answer is awaited that long after the ack window. */
      timeoutMs: number;
      command: string;
      view?: unknown;
      runAs?: JobExecRequestEvent['runAs'];
    };

interface Common {
  id: string;
  jobId: string;
  trigger: RunTrigger;
  /** When the fire was due (ms). */
  createdAt: number;
  /** The queue it is limited within: `<jobId>#<subject>` for a keyed queue, else the job. */
  scope?: string;
}

export interface HeldFire extends Common {
  state: 'held';
  payload: unknown;
}

export interface LiveFire extends Common {
  state: Exclude<FireState, 'held'>;
  jobName?: string;
  payloadDigest: string;
  delivery: Delivery;
  /** The job's limit when the fire was made. */
  limit?: number;
  /** Holds one of its scope's concurrency slots. */
  slot: boolean;
  sentAt?: number;
  /** Its host outage was announced, so a restart does not announce it again. */
  lateNotified?: true;
  /** What the gate said when it let the fire through. */
  gateOutput?: string;
}

export type Fire = HeldFire | LiveFire;

export const scopeOf = (x: { jobId: string; scope?: string }): string => x.scope ?? x.jobId;

/** The key a fire is answered under: its chat, or for a script the key of its own. */
export const chatKey = (f: LiveFire): string =>
  f.delivery.kind === 'chat' ? f.delivery.chatId : execFireKey(f.id);
