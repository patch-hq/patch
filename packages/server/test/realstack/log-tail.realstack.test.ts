// Todoist 6j4P6rh4rcrr7W6C — the host's log is written, then the entry is handed to
// the outbox (D15). A kill between the two leaves an entry on the host's disk that the
// server was never owed. The window cannot be hit on demand, so it is made: the
// server's copy of the last entry is removed, as if the outbox write never happened.
import { expect } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, TODOIST } from './checklist.js';
import { messages, until, sendAndSettle } from './harness.js';

check(
  'R2',
  'an entry in the host log that never reached the outbox is re-offered at host start: the server record has no gap',
  TODOIST.record,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'first', 'L1');
    await sendAndSettle(s, chat, 'second', 'L2');
    await st.killHost();
    await st.killServer();
    const logs = join(st.serverData, 'accounts');
    const file = readdirSync(logs)
      .map((a) => join(logs, a, 'chat-logs', `${chat}.jsonl`))
      .find((f) => {
        try {
          readFileSync(f);
          return true;
        } catch {
          return false;
        }
      });
    expect(file, 'the server keeps this chat in a log file').toBeDefined();
    const lines = readFileSync(file!, 'utf8').split('\n').filter(Boolean);
    const at = lines.findLastIndex((l) => l.includes('reply: second'));
    expect(at, 'the reply is the entry that was dropped').toBeGreaterThan(-1);
    writeFileSync(file!, `${lines.filter((_, i) => i !== at).join('\n')}\n`);
    // ...and the host's outbox never held it either.
    const outbox = join(st.hostHome, 'outbox.jsonl');
    const owed = readFileSync(outbox, 'utf8').split('\n').filter(Boolean);
    writeFileSync(
      outbox,
      `${owed.filter((l) => !(l.includes('reply: second') && l.startsWith('{"p"'))).join('\n')}\n`,
    );
    await st.startServer();
    await st.startHost();
    await st.waitHostOnline(90_000);
    await s.reconnect();
    s.follow(chat);
    await until('the dropped reply to be back in the server record', 60_000, async () => {
      const page = await s.history(chat);
      return page.entries.some((e) => e['content'] === 'reply: second');
    });
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    const seqs = page.entries.map((e) => e['seq'] as number);
    expect(new Set(seqs).size, 'every seq appears once').toBe(seqs.length);
  },
);
