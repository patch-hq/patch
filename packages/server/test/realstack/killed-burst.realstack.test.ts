// A host killed just after messages arrived on several chats: every message is
// recorded once, none stays running, and each turn either was answered or says
// it was cut off (spec/12 § Interrupted); a cut-off turn is never run twice.
import { expect } from 'vitest';
import { check, TODOIST, type Ctx } from './checklist.js';
import { messages, userCount, until, waitStatus, sleep } from './harness.js';

const CHATS = 5;

for (const delayMs of [300, 500, 700, 900, 1100, 1400]) {
  check(
    `K${delayMs}`,
    `host SIGKILLed ${delayMs} ms after two messages on each of ${CHATS} chats: each message recorded once and answered or marked cut off, no chat left running`,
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
      // Each chat settles: its last message answered, or Interrupted (cut off). Running
      // or idle with nothing said is the bug.
      await until('every chat answered or Interrupted', 120_000, () =>
        chats.every(
          ({ s, chat }, i) =>
            s.frames('chat.message', chat).some((m) => m.content === `reply: second-${i}`) ||
            s.status(chat) === 'interrupted',
        ),
      );
      await sleep(2_000);
      for (const [i, { s, chat }] of chats.entries()) {
        const page = await s.history(chat);
        c.note(`record ${i}`, messages(page.entries));
        expect(userCount(page.entries, `first-${i}`), `first-${i} once`).toBe(1);
        expect(userCount(page.entries, `second-${i}`), `second-${i} once`).toBe(1);
        const replies = (t: string): number =>
          page.entries.filter((e) => e['type'] === 'chat.message' && e['content'] === `reply: ${t}`)
            .length;
        const cutOff = page.entries.some(
          (e) =>
            (e['type'] === 'chat.message' &&
              e['role'] === 'system' &&
              String(e['content']).includes('nterrupted')) ||
            (e['type'] === 'chat.turn_ended' && e['outcome'] === 'interrupted'),
        );
        c.note(
          `record ${i} types`,
          page.entries.map((e) => `${e['type']}:${e['role'] ?? e['outcome'] ?? ''}`),
        );
        for (const t of [`first-${i}`, `second-${i}`]) {
          expect(replies(t) <= 1, `${t} answered at most once`).toBe(true);
          expect(replies(t) === 1 || cutOff, `${t} answered or its chat says it was cut off`).toBe(
            true,
          );
        }
      }
    },
  );
}
