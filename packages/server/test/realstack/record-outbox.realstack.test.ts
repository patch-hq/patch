// Todoist 6j4P6rh4rcrr7W6C — Server record and outbox are the source of truth (D11, D12, D15).
import { expect } from 'vitest';
import { check, TODOIST } from './checklist.js';
import { messages, userCount, until, waitStatus, sendAndSettle } from './harness.js';

check(
  'R1',
  'kill the server between a host write and its acknowledgement: no loss, no duplicate in the server log',
  TODOIST.record,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'first', 'L1');
    // The server commits what the host sends but its acknowledgement never arrives.
    st.proxy.holdFromServer('host.outbox_ack');
    s.send(chat, 'second', 'L2');
    await until('the server to show the reply it committed', 30_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: second'),
    );
    c.note('acks held back from the host', st.proxy.held.length);
    await st.killServer();
    st.proxy.releaseHeld();
    await st.startServer();
    await st.waitHostOnline(90_000);
    await s.reconnect();
    s.follow(chat);
    await new Promise((r) => setTimeout(r, 4_000)); // the host resends what it never saw acknowledged
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note(
      'record seqs',
      page.entries.map((e) => e['seq']),
    );
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    const seqs = page.entries.map((e) => e['seq'] as number);
    expect(new Set(seqs).size, 'every seq appears once').toBe(seqs.length);
    expect(userCount(page.entries, 'second')).toBe(1);
    expect(messages(page.entries).filter((m) => m === 'assistant: reply: second')).toHaveLength(1);
    expect(st.received().filter((r) => r.text === 'second')).toHaveLength(1);
  },
);

check('R2', 'search finds a chat while its host is stopped', TODOIST.record, async (c) => {
  const { st } = c;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'zebramarmalade quirk', 'L1');
  await st.killHost();
  await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
  const r = await st.api<unknown>('GET', '/api/chats/search?q=zebramarmalade&fullText=true');
  c.note('search answer', JSON.stringify(r.body).slice(0, 400));
  expect(r.status).toBe(200);
  expect(JSON.stringify(r.body)).toContain(chat);
});

check(
  'R3',
  'edit a message with the host stopped: the fork is made at the right point from the server record',
  TODOIST.record,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'original question', 'L1');
    const before = await s.history(chat);
    const seq = before.entries.find((e) => e['role'] === 'user')!['seq'] as number;
    await st.killHost();
    await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
    s.raw({
      type: 'chat.fork_request',
      chatId: chat,
      seq,
      message: 'edited question',
      localId: 'E1',
    });
    await until('the edit to be recorded on the server with the host away', 10_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'edited question'),
    ).catch((e) => {
      c.note('branches seen', s.frames('chat.branches', chat).length);
      c.note(
        'errors seen',
        s.frames('chat.error', chat).map((x) => x.error.code),
      );
      throw e;
    });
    await st.startHost();
    await until('the edit to reach the provider once', 30_000, () =>
      st.received().some((r) => r.text === 'edited question'),
    );
    expect(st.received().filter((r) => r.text === 'edited question')).toHaveLength(1);
  },
);

check(
  'R4',
  'start a side thread with the host stopped: the fork is made at the right point from the server record',
  TODOIST.record,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'main question', 'L1');
    const before = await s.history(chat);
    const seq = before.entries.find((e) => e['role'] === 'assistant')!['seq'] as number;
    await st.killHost();
    await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
    s.raw({
      type: 'chat.side_request',
      chatId: chat,
      seq,
      message: 'side question',
      localId: 'S1',
    });
    await until('the side thread to be recorded on the server with the host away', 10_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'side question'),
    ).catch((e) => {
      c.note('branches seen', s.frames('chat.branches', chat).length);
      c.note(
        'errors seen',
        s.frames('chat.error', chat).map((x) => x.error.code),
      );
      throw e;
    });
    await st.startHost();
    await until('the side question to reach the provider once', 30_000, () =>
      st.received().some((r) => r.text === 'side question'),
    );
    expect(st.received().filter((r) => r.text === 'side question')).toHaveLength(1);
  },
);
