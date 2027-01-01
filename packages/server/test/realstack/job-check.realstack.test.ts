// A job's check (`gate`) on the real stack: the host really runs the command, and what it
// printed reaches the prompt of the chat the job starts; and a check that holds starts nothing.
import { accessBody } from '../helpers/access-body.js';
import { expect } from 'vitest';
import { check, type Ctx } from './checklist.js';
import { until } from './harness.js';

interface Run {
  status: string;
  action?: { output?: string; chatId?: string; exitCode?: number | null };
}

async function createJob(c: Ctx, command: string): Promise<string> {
  const { st } = c;
  const made = await st.api<{ id: string }>('POST', '/api/jobs', {
    name: 'Check',
    // Fired by hand below: the trigger is not what is being tried.
    trigger: { type: 'cron', expression: '0 3 1 1 *', timezone: 'UTC' },
    gate: { hostId: st.hostId, folder: st.folder, command },
    action: {
      type: 'spawn',
      hostId: st.hostId,
      folder: st.folder,
      prompt: 'Photos waiting: {{gate.stdout}}',
    },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id;
}

const runsOf = async (c: Ctx, id: string): Promise<Run[]> =>
  (await c.st.api<{ runs: Run[] }>('GET', `/api/jobs/${id}/runs`)).body.runs;

check(
  'JC1',
  'a job’s check runs on the host, and what it prints reaches the prompt',
  'job-check',
  async (c) => {
    const { st } = c;
    const id = await createJob(c, 'echo "3 new photos"');
    const fired = await st.api('POST', `/api/jobs/${id}/run`);
    expect(fired.status).toBe(200);
    await until('the chat the job starts to be given the check’s output', 90_000, () =>
      st.received().some((r) => r.text.includes('Photos waiting: 3 new photos')),
    );
    const rows = await runsOf(c, id);
    c.note('rows', rows);
    expect(rows.map((r) => r.status)).toEqual(['ok']);
    expect(rows[0]?.action?.output).toContain('3 new photos');
    expect(rows[0]?.action?.chatId).toBeTruthy();
  },
);

check('JC2', 'a check that holds starts nothing, and says why', 'job-check', async (c) => {
  const { st } = c;
  const id = await createJob(c, 'echo "nothing new since 09:00"; exit 1');
  expect((await st.api('POST', `/api/jobs/${id}/run`)).status).toBe(200);
  await until('the hold to be written', 60_000, async () => (await runsOf(c, id)).length > 0);
  const rows = await runsOf(c, id);
  c.note('rows', rows);
  expect(rows.map((r) => r.status)).toEqual(['gate-held']);
  expect(rows[0]?.action?.output).toContain('nothing new since 09:00');
  expect(rows[0]?.action?.exitCode).toBe(1);
  // The host was never asked to start a chat.
  expect(st.received().filter((r) => r.text.includes('Photos waiting'))).toEqual([]);
});

check('JC3', 'testing a check runs it on the host and leaves no row', 'job-check', async (c) => {
  const { st } = c;
  const gate = { hostId: st.hostId, folder: st.folder };
  const run = await st.api<{ result: string; stdout: string }>('POST', '/api/jobs/gate-test', {
    gate: { ...gate, command: 'echo ready' },
  });
  c.note('run', run.body);
  expect(run.body).toMatchObject({ result: 'run', exitCode: 0 });
  expect(run.body.stdout.trim()).toBe('ready');
  const skip = await st.api<{ result: string; reason: string }>('POST', '/api/jobs/gate-test', {
    gate: { ...gate, command: 'echo not yet; exit 1' },
  });
  expect(skip.body).toMatchObject({ result: 'skip', reason: 'not yet' });
  const broken = await st.api<{ result: string }>('POST', '/api/jobs/gate-test', {
    gate: { ...gate, command: 'exit 7' },
  });
  expect(broken.body).toMatchObject({ result: 'broken', exitCode: 7 });
});

// The command line and a chat's tools ask the host, which asks over the link the check's own answer
// comes back on: waiting for one must not stop the other.
check(
  'JC4',
  'a chat on the host tests a check and runs a job through its own host',
  'job-check',
  async (c) => {
    const { st } = c;
    const chat = await st.spawnChat();
    const tried = await st.hostControl<{ result: string; reason: string }>(
      chat,
      'POST',
      '/internal/jobs/gate-test',
      { gate: { hostId: st.hostId, folder: st.folder, command: 'echo not yet; exit 1' } },
    );
    c.note('tried', tried);
    expect(tried.status).toBe(200);
    expect(tried.body).toMatchObject({ result: 'skip', reason: 'not yet' });

    const id = await createJob(c, 'sleep 2; echo "5 new photos"');
    const run = () => st.hostControl<{ fireId: string }>(chat, 'POST', `/internal/jobs/${id}/run`);
    // Not this chat's own job: whether it may is the person's setting.
    const agentsMay = async (sensitiveActions: 'off' | 'always') =>
      expect((await st.api('PATCH', '/api/settings', accessBody(sensitiveActions))).status).toBe(
        200,
      );
    await agentsMay('off');
    expect((await run()).status).toBe(403);
    await agentsMay('always');
    const fired = await run();
    c.note('fired', fired);
    expect(fired.status).toBe(200);
    expect(fired.body.fireId).toBeTruthy();
    await until('the chat the job starts to be given the check’s output', 90_000, () =>
      st.received().some((r) => r.text.includes('Photos waiting: 5 new photos')),
    );
  },
);
