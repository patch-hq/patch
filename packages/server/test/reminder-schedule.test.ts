// The reminder queue: the chat pushed to longest ago is always the next one due, so one timer waits on the first.

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { NEEDS_YOU } from '../src/notifications/needs-you-ops.js';
import { ReminderSchedule } from '../src/notifications/reminder-schedule.js';
import { testStore } from './helpers/store.js';

const quiet = pino({ level: 'silent' });

describe('the reminder schedule', () => {
  it('reminds chats in the order they were pushed to, whatever order they were saved in, and skips the seen ones', async () => {
    const store = await testStore();
    const now = Date.now();
    const rows = [
      { chatId: 'a', pushedAt: now - 100 },
      { chatId: 'b', pushedAt: now - 300 },
      { chatId: 'c', pushedAt: null },
      { chatId: 'd', pushedAt: now - 200 },
    ];
    for (const row of rows) await store.db.write(NEEDS_YOU.put, { ...row, asks: '[]' });
    const order: string[] = [];
    const schedule = new ReminderSchedule({
      db: store.db,
      logger: quiet,
      now: Date.now,
      intervalMs: () => 50,
      due: async (chatId) => {
        order.push(chatId);
        schedule.drop(chatId);
      },
    });
    await schedule.load();
    await vi.waitFor(() => expect(order).toHaveLength(3));
    expect(order).toEqual(['b', 'd', 'a']);
    schedule.close();
  });
});
