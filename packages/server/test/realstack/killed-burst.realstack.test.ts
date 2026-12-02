// A host killed just after messages arrived on several chats: every chat's
// messages are answered once, in order, and none stays running.
import { expect } from 'vitest';
import { check, TODOIST, type Ctx } from './checklist.js';
import { messages, userCount, until, waitStatus, sleep } from './harness.js';

const CHATS = 5;

for (const delayMs of [300, 500, 700, 900, 1100, 1400]) {
  check(
    `K${delayMs}`,
    `host SIGKILLed ${delayMs} ms after two messages on each of ${CHATS} chats: every message answered once, no chat left running`,
    TODOIST.hostRestart,
    async (c: Ctx) => {
      const { st } = c;
      const chats: Array<{ s: Awaited<ReturnType<Ctx['newChat']>>['s']; chat: string }> = [];
      for (let i = 0; i < CHATS; i++) chats.push(await c.newChat());
      chats.forEach(({ s, chat }, i) => {
        s.send(chat, `first-${i}`, `A${i}`);
        s.send(chat, `second-${i}`, `B${i}`);
      });
      await sleep(delayMs);
      await st.killHost();
      await st.startHost();
      // A turn whose process died with the host reads Interrupted (spec/12); the
      // person presses Continue once, and that is the only thing that moves it.
      const continued = new Set<string>();
      const answered = (): boolean =>
        chats.every(({ s, chat }, i) =>
          [`first-${i}`, `second-${i}`].every((t) =>
            s.frames('chat.message', chat).some((m) => m.content === `reply: ${t}`),
          ),
        );
      await until('every message answered', 120_000, () => {
        for (const { s, chat } of chats) {
          if (s.status(chat) === 'interrupted' && !continued.has(chat)) {
            continued.add(chat);
            s.pressContinue(chat);
          }
        }
        return answered();
      });
      c.note('chats that read Interrupted and were continued', continued.size);
      for (const { s, chat } of chats) await waitStatus(s, chat, 'idle', 60_000);
      for (const [i, { s, chat }] of chats.entries()) {
        const page = await s.history(chat);
        c.note(`record ${i}`, messages(page.entries));
        expect(userCount(page.entries, `first-${i}`), `first-${i} once`).toBe(1);
        expect(userCount(page.entries, `second-${i}`), `second-${i} once`).toBe(1);
        for (const t of [`first-${i}`, `second-${i}`]) {
          const replies = page.entries.filter(
            (e) => e['type'] === 'chat.message' && e['content'] === `reply: ${t}`,
          );
          expect(replies, `chat ${i}: one reply to ${t}`).toHaveLength(1);
        }
      }
    },
  );
}
