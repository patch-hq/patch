// Todoist 6j4P6px5fjGhH4cj — Host offline everywhere (D21, D33–35).
import { expect } from 'vitest';
import { check, TODOIST } from './checklist.js';
import { mentioning, until, waitStatus, sendAndSettle, sleep } from './harness.js';

check(
  'O1',
  'host link silent but not closed: every active chat on it reads host_offline within 15 s',
  TODOIST.hostOffline,
  async (c) => {
    const { st } = c;
    const { s, chat: idleChat } = await c.newChat();
    await sendAndSettle(s, idleChat, 'warm up', 'L0');
    const busyChat = await st.spawnChat();
    s.follow(busyChat);
    s.send(busyChat, '[hold:o1] busy', 'L1');
    await waitStatus(s, busyChat, 'running');
    const t0 = Date.now();
    st.freezeHost(); // SIGSTOP: the socket stays open and says nothing, like a shut laptop lid
    try {
      await until(
        'both chats to read host_offline',
        90_000,
        () => s.status(idleChat) === 'host_offline' && s.status(busyChat) === 'host_offline',
      ).catch((e) => {
        c.note('idle chat run', s.statusRun(idleChat));
        c.note('busy chat run', s.statusRun(busyChat));
        throw e;
      });
      const took = Date.now() - t0;
      c.note('seconds until both chats read host_offline', (took / 1000).toFixed(1));
      c.note('idle chat run', s.statusRun(idleChat));
      c.note('busy chat run', s.statusRun(busyChat));
      expect(took).toBeLessThanOrEqual(15_000);
    } finally {
      st.thawHost();
    }
  },
);

check(
  'O2',
  'an announced host restart reads host_restarting, never host_offline or failed',
  TODOIST.hostOffline,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    s.send(chat, '[hold:o2] working through the restart', 'L1');
    await waitStatus(s, chat, 'running');
    await st.stopHostGraceful();
    await waitStatus(s, chat, 'host_restarting', 10_000);
    await sleep(8_000); // well inside the two-minute restart window
    c.note('run while the host is away', s.statusRun(chat));
    expect(s.statusRun(chat)).toContain('host_restarting');
    expect(s.statusRun(chat)).not.toContain('host_offline');
    expect(s.statusRun(chat)).not.toContain('failed');
    await st.startHost();
    st.release('o2');
    await waitStatus(s, chat, 'idle', 60_000);
    c.note('run end to end', s.statusRun(chat));
    expect(s.statusRun(chat)).not.toContain('host_offline');
    expect(s.statusRun(chat)).not.toContain('failed');
  },
);

check(
  'O3',
  "host back after a real outage: statuses return, the chat cut mid-turn has one 'host was offline' entry and the idle chat none",
  TODOIST.hostOffline,
  async (c) => {
    const { st } = c;
    const { s, chat: idleChat } = await c.newChat();
    await sendAndSettle(s, idleChat, 'warm up', 'L0');
    const busyChat = await st.spawnChat();
    s.follow(busyChat);
    s.send(busyChat, '[hold:o3] busy', 'L1');
    await waitStatus(s, busyChat, 'running');
    await st.killHost();
    await waitStatus(s, busyChat, 'host_offline', 30_000);
    await sleep(65_000); // a drop under a minute writes no line (O3c)
    await st.startHost();
    await waitStatus(s, idleChat, 'idle', 45_000);
    await waitStatus(s, busyChat, ['idle', 'failed'], 45_000);
    await sleep(1_500);
    const busyLines = mentioning((await s.history(busyChat)).entries, /"hostOffline"/);
    const idleLines = mentioning((await s.history(idleChat)).entries, /"hostOffline"/);
    c.note('status run', s.statusRun(busyChat));
    c.note("entries mentioning 'was offline'", busyLines);
    expect(s.statusRun(idleChat).at(-1)).toBe('idle');
    expect(busyLines.length, "exactly one 'host was offline' entry in the busy chat").toBe(1);
    expect(idleLines, "no 'host was offline' entry in the idle chat").toEqual([]);
  },
);

check(
  'O3b',
  "an announced restart writes no 'host was offline' entry",
  TODOIST.hostOffline,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warm up', 'L0');
    await st.stopHostGraceful();
    await waitStatus(s, chat, 'host_restarting', 10_000);
    await sleep(65_000); // as long as the real outage in O3, but announced
    await st.startHost();
    await waitStatus(s, chat, 'idle', 45_000);
    await sleep(1_500);
    const page = await s.history(chat);
    const offlineLines = mentioning(page.entries, /"hostOffline"/);
    c.note('status run', s.statusRun(chat));
    expect(s.statusRun(chat)).not.toContain('host_offline');
    expect(offlineLines, "no 'host was offline' entry").toEqual([]);
  },
);

check(
  'O3c',
  "a drop under a minute writes no 'host was offline' entry",
  TODOIST.hostOffline,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    s.send(chat, '[hold:o3c] busy', 'L0');
    await waitStatus(s, chat, 'running');
    await st.killHost();
    await waitStatus(s, chat, 'host_offline', 30_000);
    await sleep(3_000);
    await st.startHost();
    await waitStatus(s, chat, ['idle', 'failed'], 45_000);
    await sleep(1_500);
    const page = await s.history(chat);
    const offlineLines = mentioning(page.entries, /"hostOffline"/);
    c.note('status run', s.statusRun(chat));
    expect(offlineLines, "no 'host was offline' entry").toEqual([]);
  },
);
