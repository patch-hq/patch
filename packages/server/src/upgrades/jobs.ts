import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { editJsonIn, isRecord, writeJson } from './saved-json.js';
import type { Upgrade } from './index.js';

/** A job's goal was one line of prose; it is a set of goals. */
export const jobGoals: Upgrade = {
  name: 'a job has a set of goals',
  run(ctx) {
    editJsonIn(join(ctx.accountDir(), 'jobs'), ctx.logger, (job) => {
      const action = job['action'];
      if (!isRecord(action) || typeof action['goal'] !== 'string') return;
      const { goal, ...rest } = action;
      const goals = {
        goals: [{ id: randomUUID(), title: goal, instructions: '', items: [] }],
      };
      return { ...job, action: { ...rest, goals } };
    });
  },
};

/** A chat that waited for a webhook was a job owned by the chat; it is a subscription. */
export const jobSubscriptions: Upgrade = {
  name: 'what a chat waits for is a subscription',
  run(ctx) {
    const jobs = join(ctx.accountDir(), 'jobs');
    const subscriptions = join(ctx.accountDir(), 'subscriptions');
    editJsonIn(jobs, ctx.logger, (job) => {
      const { id, ownerChatId: chatId, trigger } = job;
      if (typeof chatId !== 'string' || !isRecord(trigger) || trigger['type'] !== 'webhook') return;
      const to = join(subscriptions, `${String(id)}.json`);
      mkdirSync(subscriptions, { recursive: true });
      if (!existsSync(to)) {
        writeJson(to, {
          id,
          chatId,
          ...(trigger['group'] !== undefined
            ? { group: trigger['group'] }
            : { address: trigger['address'] }),
          filter: job['filter'] ?? null,
          line: job['name'],
          ...(job['expiresAt'] !== undefined ? { expiresAt: job['expiresAt'] } : {}),
          createdAt: job['createdAt'],
        });
      }
      rmSync(join(jobs, `${String(id)}.json`));
    });
  },
};
