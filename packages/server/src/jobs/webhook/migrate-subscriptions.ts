// Delete once every install has opened its jobs with this in place: a chat's subscription or
// watch used to be a job (`subscription` or `ownerChatId`), and is now a record of its own.

import type { Job } from '../types.js';
import type { Subscription } from './subscriptions.js';

/** The subscription a job stood for, or null when it is an ordinary job. */
export function subscriptionOfJob(job: Job): Subscription | null {
  const { ownerChatId, trigger } = job;
  if (ownerChatId === undefined || trigger.type !== 'webhook') return null;
  return {
    id: job.id,
    chatId: ownerChatId,
    ...(trigger.group !== undefined
      ? { group: trigger.group }
      : { address: trigger.address as string }),
    filter: job.filter ?? null,
    line: job.name,
    ...(job.expiresAt !== undefined ? { expiresAt: job.expiresAt } : {}),
    createdAt: job.createdAt,
  };
}
