// One check = one acceptance line from the server-owned refactor's Todoist
// checklist, run against the real stack (harness.ts). Each writes its outcome and
// the evidence it saw to .report/<id>.json; scripts/realstack.mjs turns those into
// the pass/fail table. A check that cannot pass today is expected to FAIL — that
// is the point; none of them is skipped or loosened to go green.

import { it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RealStack, type Surface } from './harness.js';

const here = dirname(fileURLToPath(import.meta.url));
export const REPORT_DIR = join(here, '.report');

/** The Todoist subtasks of "Patch refactor: finish and verify the server-owned redesign". */
export const TODOIST = {
  record: '6j4P6rh4rcrr7W6C', // Server record and outbox are the source of truth
  serverRestart: '6j4P6rPqmXRVCXGj', // Server restart breaks nothing
  hostRestart: '6j4P6q7GVqmR2pcj', // Host restart keeps work running
  interrupted: '6j4P6qF559wpfMcj', // Interrupted turns and Continue
  held: '6j4P6rRGQ4Gq3Wjj', // Messages to an offline host are held
  hostOffline: '6j4P6px5fjGhH4cj', // Host offline everywhere
} as const;

export interface Ctx {
  st: RealStack;
  /** Note something the check saw; it goes in the report next to the verdict. */
  note(label: string, value: unknown): void;
  /** A surface already connected and following a freshly spawned chat. */
  newChat(surface?: string): Promise<{ s: Surface; chat: string }>;
}

const fmt = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, 0));

export function check(
  id: string,
  title: string,
  todoist: string,
  body: (c: Ctx) => Promise<void>,
  timeoutMs = 420_000,
): void {
  it(
    `${id} ${title}`,
    async () => {
      mkdirSync(REPORT_DIR, { recursive: true });
      const st = new RealStack({ name: id });
      const evidence: string[] = [];
      let status: 'pass' | 'fail' = 'pass';
      let error: string | undefined;
      const c: Ctx = {
        st,
        note: (label, value) => evidence.push(`${label}: ${fmt(value)}`),
        async newChat(surface = 's1') {
          const s = await st.surface(surface);
          const chat = await st.spawnChat();
          s.follow(chat);
          return { s, chat };
        },
      };
      const load = (): string =>
        loadavg()
          .map((n) => n.toFixed(0))
          .join('/');
      evidence.push(`machine load average (1/5/15 min) at start: ${load()}`);
      try {
        await st.start();
        await body(c);
      } catch (e) {
        status = 'fail';
        error = (e as Error).message;
        for (const sf of st.openedSurfaces)
          evidence.push(`status runs seen by ${sf.id}: ${fmt(sf.statusRuns())}`);
        evidence.push(`provider received: ${fmt(st.received().map((r) => `${r.pid}:${r.text}`))}`);
        evidence.push(
          `server log (tail): ${st.logTail('server', 6).replace(/\n/g, ' | ').slice(0, 700)}`,
        );
        evidence.push(
          `host log (tail): ${st.logTail('host', 6).replace(/\n/g, ' | ').slice(0, 700)}`,
        );
      } finally {
        evidence.push(`machine load average at end: ${load()}`);
        writeFileSync(
          join(REPORT_DIR, `${id}.json`),
          JSON.stringify({ id, title, todoist, status, error, evidence }, null, 2),
        );
        await st.stop();
      }
      if (status === 'fail') throw new Error(error);
    },
    timeoutMs,
  );
}
