// Group 9B: dispatcher — mustache substitution, host online vs offline,
// pending buffer + flush, cap enforcement.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { serverGolden } from './golden/index.js';
import { renderPrompt } from '../src/jobs/fire-prompt.js';
import { JobLogs } from '../src/jobs/logs.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '../src/jobs/types.js';
import type { GoalSetInput } from '@patch/wire';
import type { Job } from '../src/jobs/types.js';

// Paths that the mocked fs calls below should fail for — set per-test,
// cleared in afterEach. Everything else delegates to the real fs module.
// This lets us deterministically exercise the fs-error catch branches in
// the store (rmSync failures on the fire files)
// without racy real-world filesystem tricks.
const GOALS: GoalSetInput = {
  goals: [{ id: 'g1', title: 'Ship the release by Friday', instructions: '', items: [] }],
};
const failRmFor = new Set<string>();

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      const path = String(args[0]);
      if (failRmFor.has(path)) throw new Error(`mocked rm failure: ${path}`);
      return actual.rmSync(...args);
    },
  };
});

// Imported AFTER vi.mock so the dispatcher module picks up the mocked fs
// bindings (vi.mock is hoisted above imports by vitest regardless of
// declaration order, but importing dynamically here keeps intent explicit).
const { JobDispatcher } = await import('../src/jobs/dispatcher.js');

// A dispatcher keeps retry timers and queued pumps alive until closed; one a
// test never closed would scan its data dir after afterEach has deleted it.
const { JobDispatcher: BaseJobDispatcher } = { JobDispatcher };
const opened: Array<InstanceType<typeof BaseJobDispatcher>> = [];
/** The chats `landed` has told a host made: what the roster knows. */
const made = new Set<string>();
class TrackedJobDispatcher extends BaseJobDispatcher {
  constructor(...[o, ...rest]: ConstructorParameters<typeof BaseJobDispatcher>) {
    super({ chatExists: (id) => made.has(id), ...o }, ...rest);
    opened.push(this);
  }
}
afterEach(async () => {
  for (const d of opened.splice(0)) d.close();
  made.clear();
});

const silentLogger = pino({ level: 'silent' });

/** The host says the chat of the last spawn it was sent exists: what waited for it may go. */
async function landed(link: InProcessHostLink): Promise<void> {
  const spawn = link.sent
    .map((s) => s.event)
    .filter((e) => e.type === 'chat.spawn_request')
    .at(-1);
  if (spawn?.type !== 'chat.spawn_request') throw new Error('no spawn was sent');
  made.add(spawn.chatId as string);
  await link.emit({
    type: 'chat.spawned',
    chatId: spawn.chatId as string,
    hostId: 'd1',
    folder: spawn.folder,
  });
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'j_00000000000000000000000012',
    name: 'test',
    enabled: true,
    trigger: { type: 'cron', expression: '* * * * *' },
    filter: null,
    action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('JobDispatcher', () => {
  let dir: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-disp-'));
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('mustache-substitutes prompt with payload values', async () => {
    const out = renderPrompt(
      {
        type: 'spawn',
        hostId: 'd1',
        folder: '/x',
        prompt: 'PR by {{payload.user.login}} merged: {{payload.title}}',
      },
      { payload: { user: { login: 'tom' }, title: 'My PR' } },
    );
    expect(out).toContain('PR by tom merged: My PR');
  });

  // Escaping is a PER-RENDER choice, not a global one. `renderPrompt` used to
  // set `Mustache.escape` on the shared module as a side effect, which meant the
  // OTHER render in this file — the `continue` action's chat `key`, which
  // decides which conversation a fire lands in — was only unescaped because a
  // prompt happened to have been rendered first in the same process. A `&` in a
  // key that escaped would silently fork a job's chat into a new one.
  it('renders a prompt unescaped WITHOUT mutating the shared Mustache module', async () => {
    const Mustache = (await import('mustache')).default;
    const before = Mustache.escape;
    const out = renderPrompt(
      {
        type: 'spawn',
        hostId: 'd1',
        folder: '/x',
        prompt: 'subject: {{payload.title}}',
      },
      { payload: { title: 'Tom & Eleanor <3 "quotes"' } },
    );
    // The prompt is a user turn in a chat, not HTML — it must come through raw.
    expect(out).toBe('subject: Tom & Eleanor <3 "quotes"');
    // ...and the module everyone else shares is exactly as it was.
    expect(Mustache.escape).toBe(before);
    expect(Mustache.render('{{a}}', { a: '&' })).toBe('&amp;');
  });

  it('keys the first fire after a restart the same as every later one', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    const job = makeJob({
      action: { type: 'continue', hostId: 'd1', folder: '/persist', prompt: 'go', key: '{{task}}' },
    });
    await disp.dispatch(job, { task: 'Fix A/B & C' }, 'webhook');
    const spawn = link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
    const chatId = spawn?.type === 'chat.spawn_request' ? spawn.chatId : '';
    expect(chatId).toContain('Fix-A-B-C');
    expect(chatId).not.toMatch(/x2F|amp/);
  });

  it('skill action turns into /skill\\n\\n<json-payload>', async () => {
    const out = renderPrompt(
      { type: 'spawn', hostId: 'd1', folder: '/x', skill: 'todoist-handler' },
      { payload: { task: { id: 1 } } },
    );
    expect(out).toContain('/todoist-handler');
    expect(out).toContain('"payload"');
    expect(out).toContain('"task"');
  });

  it('skill + prompt → /skill\\n\\n<rendered prompt> (prompt is the skill body, payload via mustache)', async () => {
    const out = renderPrompt(
      {
        type: 'spawn',
        hostId: 'd1',
        folder: '/x',
        skill: 'forage-podcast',
        prompt: 'Focus on {{season}} near home.',
      },
      { season: 'autumn' },
    );
    expect(out).toBe('/forage-podcast\n\nFocus on autumn near home.');
  });

  describe('a fire as the host is sent it', () => {
    const spawn = { type: 'spawn', hostId: 'd1', folder: '/x' } as const;
    const payload = { payload: { event_data: { id: 7 } } };
    const fire = async (
      action: Job['action'],
      body: unknown,
      trigger: Job['trigger'],
      run: 'webhook' | 'cron' = 'webhook',
    ) => {
      const link = new InProcessHostLink();
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'fixed1',
      });
      await disp.dispatch(makeJob({ trigger, action }), body, run);
      disp.close();
      const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
      if (sent?.type !== 'chat.spawn_request') throw new Error('no spawn sent');
      return sent;
    };
    const hook: Job['trigger'] = { type: 'webhook', address: 'a_test' };
    const cron: Job['trigger'] = { type: 'cron', expression: '* * * * *' } as Job['trigger'];

    it("carries the job's words alone, and says the rest as typed facts of its source", async () => {
      const sent = await fire(
        { ...spawn, prompt: 'task {{payload.event_data.id}}' },
        payload,
        hook,
      );
      expect(sent.prompt).toBe('task 7');
      expect(sent.source).toEqual({
        kind: 'job',
        jobId: 'j_00000000000000000000000012',
        name: 'test',
        autonomy: DEFAULT_JOB_AUTONOMY_PROMPT,
        event: payload,
        mark: expect.stringMatching(/^[0-9a-f]{16}$/),
      });
    });

    it('carries no request for a trigger that has none, or when the job opts out', async () => {
      expect(
        (await fire({ ...spawn, prompt: 'go' }, { firedAt: 1 }, cron, 'cron')).source,
      ).not.toHaveProperty('event');
      expect(
        (await fire({ ...spawn, prompt: 'go', includePayload: false }, payload, hook)).source,
      ).not.toHaveProperty('event');
    });

    it('carries the request whole when the job asks, whether or not it says so', async () => {
      for (const includePayload of [true, undefined]) {
        expect(
          (await fire({ ...spawn, prompt: 'go', includePayload }, payload, hook)).source,
        ).toMatchObject({
          event: payload,
        });
      }
    });

    it('carries a skill alone as its command with the payload once, and no request after it', async () => {
      const sent = await fire({ ...spawn, skill: 's' }, payload, hook);
      expect(sent.prompt?.match(/"event_data"/g)).toHaveLength(1);
      expect(sent.source).not.toHaveProperty('event');
    });

    it('cuts a request too big for a turn, and says how much', async () => {
      const big = { payload: { text: 'x'.repeat(30_000) } };
      const { source } = await fire({ ...spawn, prompt: 'go' }, big, hook);
      expect(source).toMatchObject({
        event: { truncated: expect.stringContaining('more characters not shown') },
      });
    });

    it('a script action renders nothing', async () => {
      const script = { type: 'script', hostId: 'd1', folder: '/x', command: 'true' } as const;
      expect(renderPrompt(script, payload)).toBeUndefined();
    });
  });

  it('spawn → host-link send when online', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    const result = await disp.dispatch(makeJob(), { firedAt: '2026-01-01' }, 'cron');
    expect(result.status).toBe('sent');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request') {
      expect(sent.event.folder).toBe('/work');
      expect(sent.event.prompt).toBe('go');
      expect(sent.event.source).toMatchObject({
        kind: 'job',
        autonomy: DEFAULT_JOB_AUTONOMY_PROMPT,
      });
      expect(sent.event.localId).toBe('job-j_00000000000000000000000012-fixed1');
      // spec/08 ## Action: a job-spawned chat opens in the ACTIVE inbox unless
      // its action opts into `hidden` — a run that stops on a question has to
      // be visible to be answerable.
      expect(sent.event.hidden).toBe(false);
    }
    disp.close();
  });

  it('spawn with action.startHidden spawns into Hidden (spec/08 ## Action)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    const action = {
      type: 'spawn',
      hostId: 'd1',
      folder: '/work',
      prompt: 'go',
      startHidden: true,
    };
    await disp.dispatch(makeJob({ action }), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request') expect(sent.event.hidden).toBe(true);
    disp.close();
  });

  it('spawn with action.goals forwards it on the chat.spawn_request (spec/04 § Goals, spec/08 ## Action)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    const action = {
      type: 'spawn',
      hostId: 'd1',
      folder: '/work',
      prompt: 'go',
      goals: GOALS,
    };
    await disp.dispatch(makeJob({ action }), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request') {
      expect(sent.event.goals).toEqual(GOALS);
    }
    disp.close();
  });

  it('spawn with action.loop forwards it on the chat.spawn_request; without it none is sent (spec/08 ## Action)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    const action = {
      type: 'spawn',
      hostId: 'd1',
      folder: '/work',
      prompt: 'go',
      loop: { every: '10m', message: 'check the build' },
    };
    await disp.dispatch(makeJob({ action }), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    if (sent && sent.event.type === 'chat.spawn_request') {
      expect(sent.event.loop).toEqual({ every: '10m', message: 'check the build' });
    } else {
      throw new Error('no spawn_request sent');
    }
    disp.close();
  });

  it('spawn with no action.goals sends no goals field at all', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    await disp.dispatch(makeJob(), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request') {
      expect(sent.event.goals).toBeUndefined();
    }
    disp.close();
  });

  // spec/08 ## Action — `notifyOnComplete` is read SERVER-SIDE, by
  // `ChatCompletionNotifier` when the chat settles. It must therefore NOT reach
  // the host: nothing about it changes how the turn runs, and the actions the
  // host parses are `.strict()`, so a host on an older host would reject a
  // frame carrying an unknown key. Pinned so nobody later "plumbs it through".
  it('spawn with action.notifyOnComplete sends a frame identical to one without it', async () => {
    async function frameFor(action: Record<string, unknown>): Promise<unknown> {
      const link = new InProcessHostLink();
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'fixed1',
      });
      await disp.dispatch(makeJob({ action }), { firedAt: '2026-01-01' }, 'cron');
      const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
      disp.close();
      expect(sent).toBeDefined();
      return sent?.event;
    }
    const base = { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' };
    const plain = await frameFor(base);
    for (const value of [false, true]) {
      const withFlag = await frameFor({ ...base, notifyOnComplete: value });
      expect(withFlag).toEqual(plain);
      expect(withFlag && 'notifyOnComplete' in (withFlag as object)).toBe(false);
    }
  });

  it('a continue action keeps the flag off the wire on both the spawn and the input', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    const job = makeJob({
      id: 'j_00000000000000000000N0T1FY',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'tick',
        notifyOnComplete: false,
      },
    });
    await disp.dispatch(job, {}, 'cron');
    await disp.dispatch(job, {}, 'cron');
    for (const s of link.sent) {
      expect('notifyOnComplete' in s.event).toBe(false);
    }
    // And the placement it DOES carry is untouched by the new flag.
    const spawn = link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
    if (spawn && spawn.type === 'chat.spawn_request') expect(spawn.hidden).toBe(false);
    disp.close();
  });

  it('continue forwards action.permissionMode onto the creating spawn request', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    const job = makeJob({
      id: 'j_000000000000000000C0NTPERM',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'tick',
        permissionMode: 'bypassPermissions',
      },
    });
    await disp.dispatch(job, {}, 'cron');
    const spawn = link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
    expect(spawn).toBeDefined();
    if (spawn && spawn.type === 'chat.spawn_request')
      expect(spawn.permissionMode).toBe('bypassPermissions');
    disp.close();
  });

  // spec/08 § Action: a job's permission mode is decided by the job, not by
  // whichever host the fire lands on. Unlike `model` — where omitting the field
  // IS the setting — the mode is always sent, so raising a host's default to a
  // blocking mode for the person sitting at it cannot silently stall every
  // unattended job running there.
  it('spawn without action.permissionMode sends auto (spec/08 § Action)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    await disp.dispatch(makeJob(), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request')
      expect(sent.event.permissionMode).toBe('auto');
    disp.close();
  });

  it('spawn forwards action.permissionMode onto the spawn request (spec/08 § Action)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    const action = {
      type: 'spawn',
      hostId: 'd1',
      folder: '/work',
      prompt: 'go',
      permissionMode: 'plan',
    };
    await disp.dispatch(makeJob({ action }), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request')
      expect(sent.event.permissionMode).toBe('plan');
    disp.close();
  });

  // spec/08 § Action: an action may store the model its chat runs on. The wire
  // event's `model` is optional at every spawn site, and OMITTING it is what
  // selects the host's last-used model — so an action without one must send no
  // field at all rather than a null/empty placeholder.
  it('spawn forwards action.model onto the spawn request (spec/08 § Action)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    const action = {
      type: 'spawn',
      hostId: 'd1',
      folder: '/work',
      prompt: 'go',
      model: 'claude-opus-5',
    };
    await disp.dispatch(makeJob({ action }), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request')
      expect(sent.event.model).toBe('claude-opus-5');
    disp.close();
  });

  it('spawn with no action.model omits the field entirely (host last-used wins)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
    });
    await disp.dispatch(makeJob(), { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.spawn_request') {
      expect(sent.event.model).toBeUndefined();
      expect('model' in sent.event).toBe(false);
    }
    disp.close();
  });

  it('ensure forwards action.model on the fire that CREATES the durable chat', async () => {
    const link = new InProcessHostLink();
    let n = 0;
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => `fid${++n}`,
    });
    const job = makeJob({
      id: 'j_00000000000000000000000009',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'tick',
        model: 'claude-haiku-4-5',
      },
    });
    await disp.dispatch(job, {}, 'cron');
    await landed(link);
    await disp.dispatch(job, {}, 'cron');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    expect(spawns).toHaveLength(1);
    const spawn = spawns[0]?.event;
    if (spawn && spawn.type === 'chat.spawn_request') expect(spawn.model).toBe('claude-haiku-4-5');
    // The later fire is a plain input into the chat that already exists — a
    // chat's model is fixed for its life, so there is nothing to carry.
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    expect(inputs).toHaveLength(1);
    expect(inputs[0] && 'model' in inputs[0].event).toBe(false);
    disp.close();
  });

  // spec/08 ## Action — `hidden` on `ensure` places the chat the fire CREATES,
  // which is the only fire that places anything; every later fire is a
  // `chat.input` into a chat that already has a home.
  it('ensure with action.startHidden creates its durable chat in Hidden', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    const job = makeJob({
      id: 'j_0000000000000000000000H1DE',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'tick',
        startHidden: true,
      },
    });
    await disp.dispatch(job, {}, 'cron');
    await landed(link);
    await disp.dispatch(job, {}, 'cron');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    expect(spawns).toHaveLength(1);
    const spawn = spawns[0]?.event;
    if (spawn && spawn.type === 'chat.spawn_request') expect(spawn.hidden).toBe(true);
    // The second fire is a plain input — it carries no placement at all.
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    expect(inputs).toHaveLength(1);
    expect(inputs[0] && 'hidden' in inputs[0].event).toBe(false);
    disp.close();
  });

  // spec/04 § Goals, spec/08 ## Action — same creation-only rule as `hidden`.
  it('continue with action.goals sets it on the durable chat it creates, never on a later input', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    const job = makeJob({
      id: 'j_0000000000000000000000G0AZ',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'tick',
        goals: GOALS,
      },
    });
    await disp.dispatch(job, {}, 'cron');
    await landed(link);
    await disp.dispatch(job, {}, 'cron');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    expect(spawns).toHaveLength(1);
    const spawn = spawns[0]?.event;
    if (spawn && spawn.type === 'chat.spawn_request') expect(spawn.goals).toEqual(GOALS);
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    expect(inputs).toHaveLength(1);
    expect(inputs[0] && 'goals' in inputs[0].event).toBe(false);
    disp.close();
  });

  // A KEYED ensure is the case `hidden` was actually asked for: one durable
  // chat per Todoist task is one inbox row per task.
  it('a keyed ensure hides each subject chat it creates', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    const job = makeJob({
      id: 'j_00000000000000000000000KEY',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'build {{task}}',
        key: '{{task}}',
        startHidden: true,
      },
    });
    await disp.dispatch(job, { task: 'alpha' }, 'webhook');
    await disp.dispatch(job, { task: 'beta' }, 'webhook');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    expect(spawns).toHaveLength(2);
    for (const s of spawns) {
      if (s.event.type === 'chat.spawn_request') expect(s.event.hidden).toBe(true);
    }
    disp.close();
  });

  // The default is unchanged: an ensure job nobody has ticked the box on still
  // creates its chat in the active inbox.
  it('ensure without hidden still creates its chat in the active inbox', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    await disp.dispatch(
      makeJob({
        id: 'j_000000000000000000000SH0WN',
        action: { type: 'continue', hostId: 'd1', folder: '/persist', prompt: 'tick' },
      }),
      {},
      'cron',
    );
    const spawn = link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
    expect(spawn).toBeDefined();
    if (spawn && spawn.type === 'chat.spawn_request') expect(spawn.hidden).toBe(false);
    disp.close();
  });

  it('message action → chat.input event', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
    });
    await disp.dispatch(
      makeJob({ action: { type: 'message', chatId: 'c_abc', prompt: 'hi {{name}}' } }),
      { name: 'world' },
      'cron',
    );
    const sent = link.sent.find((s) => s.event.type === 'chat.input');
    expect(sent).toBeDefined();
    if (sent && sent.event.type === 'chat.input') {
      expect(sent.event.chatId).toBe('c_abc');
      expect(sent.event.message).toBe('hi world');
      expect(sent.event.localId).toBe('job-j_00000000000000000000000012-fid');
      // spec/04 § Hidden — marked as a job's, so it cannot un-hide the chat.
      expect(sent.event.source).toEqual({
        kind: 'job',
        jobId: 'j_00000000000000000000000012',
        name: 'test',
        autonomy: DEFAULT_JOB_AUTONOMY_PROMPT,
      });
    }
    disp.close();
  });

  it("a chat's subscription delivery carries its line and the request on the source", async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
      timeZone: () => 'UTC',
    });
    const job = makeJob({
      name: 'Delivery updates',
      ownerChatId: 'c_abc',
      trigger: { type: 'webhook', address: 'a_phone' },
      action: { type: 'message', chatId: 'c_abc', prompt: 'Delivery updates' },
    });
    const request = { payload: {}, webhook: { id: 'a_phone', name: 'Phone' } };
    await disp.dispatch(job, request, 'webhook');
    const [input] = link.sent.flatMap((s) => (s.event.type === 'chat.input' ? [s.event] : []));
    expect(input?.message).toBe('Delivery updates');
    expect(input?.source).toEqual({
      kind: 'job',
      jobId: job.id,
      name: 'Delivery updates',
      autonomy: DEFAULT_JOB_AUTONOMY_PROMPT,
      event: request,
      mark: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    disp.close();
  });

  it('ensure action: first fire SPAWNS the durable chat, later fires MESSAGE the same chat', async () => {
    const link = new InProcessHostLink();
    let n = 0;
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => `fid${++n}`,
    });
    const job = makeJob({
      id: 'j_00000000000000000000000008',
      action: { type: 'continue', hostId: 'd1', folder: '/persist', prompt: 'tick' },
    });
    await disp.dispatch(job, {}, 'cron');
    await landed(link);
    await disp.dispatch(job, {}, 'cron');
    await disp.dispatch(job, {}, 'cron');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    // Exactly one spawn (the first fire); the rest message the same chat.
    expect(spawns).toHaveLength(1);
    expect(inputs).toHaveLength(2);
    const spawn = spawns[0]?.event;
    if (spawn && spawn.type === 'chat.spawn_request') {
      expect(spawn.chatId).toBe('jobchat-j_00000000000000000000000008');
      expect(spawn.folder).toBe('/persist');
      // The persistent chat is meant to be found/followed — NOT archived.
      expect(spawn.hidden).toBe(false);
    }
    for (const i of inputs) {
      if (i.event.type === 'chat.input')
        expect(i.event.chatId).toBe('jobchat-j_00000000000000000000000008');
    }
    disp.close();
  });

  it('ensure action: a chat already in the registry is messaged, never re-spawned', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'x',
      // Simulate the persistent chat already existing (e.g. after a restart).
      chatExists: (id) => id === 'jobchat-j_00000000000000000000000014',
    });
    await disp.dispatch(
      makeJob({
        id: 'j_00000000000000000000000014',
        action: { type: 'continue', hostId: 'd1', folder: '/p', prompt: 'go' },
      }),
      {},
      'cron',
    );
    expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(0);
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    expect(inputs).toHaveLength(1);
    if (inputs[0]?.event.type === 'chat.input') {
      expect(inputs[0].event.chatId).toBe('jobchat-j_00000000000000000000000014');
    }
    disp.close();
  });

  it('message action: a chat only the roster holds is loaded before its host is chosen, so the fire goes to it or is held for it', async () => {
    const run = async (online: boolean) => {
      const link = new InProcessHostLink();
      link.setHostId(online ? 'd1' : 'other');
      const hosts = new Map<string, string>();
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        timeZone: () => 'UTC',
        logger: silentLogger,
        idGenerator: () => 'fid',
        chatsReady: async (ids) => {
          await Promise.resolve();
          for (const id of ids) hosts.set(id, 'd1');
          return new Map();
        },
        chatHost: (chatId) => hosts.get(chatId) ?? null,
      });
      await disp.dispatch(
        makeJob({ action: { type: 'message', chatId: 'c_cold', prompt: 'hi' } }),
        {},
        'cron',
      );
      disp.close();
      return link.sent.filter((s) => s.event.type === 'chat.input');
    };
    expect(await run(true)).toHaveLength(1);
    expect(await run(false)).toHaveLength(0);
  });

  it('ensure action: a chat only the roster holds is read before the fire decides, so it is messaged and not re-spawned', async () => {
    const link = new InProcessHostLink();
    const id = 'jobchat-j_00000000000000000000000014';
    const loaded = new Set<string>();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      timeZone: () => 'UTC',
      logger: silentLogger,
      idGenerator: () => 'x',
      chatsReady: async (ids) => {
        await Promise.resolve();
        for (const chatId of ids) if (chatId === id) loaded.add(chatId);
        return new Map();
      },
      chatExists: (chatId) => loaded.has(chatId),
    });
    await disp.dispatch(
      makeJob({
        id: 'j_00000000000000000000000014',
        action: { type: 'continue', hostId: 'd1', folder: '/p', prompt: 'go' },
      }),
      {},
      'cron',
    );
    expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(0);
    expect(link.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1);
    disp.close();
  });

  it('continue action: editing the job model switches the chat it already owns, ahead of the input', async () => {
    const id = 'jobchat-j_00000000000000000000000015';
    const run = async (chatModel: string | null): Promise<string[]> => {
      const link = new InProcessHostLink();
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'x',
        chatExists: (c) => c === id,
        chatModel: () => chatModel,
      });
      await disp.dispatch(
        makeJob({
          id: 'j_00000000000000000000000015',
          action: { type: 'continue', hostId: 'd1', folder: '/p', prompt: 'go', model: 'new-m' },
        }),
        {},
        'cron',
      );
      disp.close();
      return link.sent.map((s) =>
        s.event.type === 'chat.model_request'
          ? `model:${s.event.chatId}:${s.event.model}`
          : s.event.type,
      );
    };
    expect(await run('old-m')).toEqual([`model:${id}:new-m`, 'chat.input']);
    expect(await run('new-m')).toEqual(['chat.input']);
    expect(await run(null)).toEqual(['chat.input']);
  });

  it('buffers when host offline, flushes on reconnect', async () => {
    const link = new InProcessHostLink();
    link.setStatus('offline');
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
    });
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000003' }), { firedAt: 'a' }, 'cron');
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000003' }), { firedAt: 'b' }, 'cron');
    expect(link.sent).toHaveLength(0);
    expect(readdirSync(join(dir, 'fires'))).toHaveLength(2);

    // Flip online — flush should fire.
    link.setStatus('online');
    await disp.settled();
    expect(link.sent.length).toBe(2);
    expect(readdirSync(join(dir, 'fires'))).toHaveLength(2);
    disp.close();
  });

  it('caps pending per job, drops oldest', async () => {
    const link = new InProcessHostLink();
    link.setStatus('offline');
    let counter = 0;
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      pendingCapPerJob: 2,
      idGenerator: () => `id${++counter}`,
    });
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000013' }), { firedAt: 'a' }, 'cron');
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000013' }), { firedAt: 'b' }, 'cron');
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000013' }), { firedAt: 'c' }, 'cron');
    const remaining = readdirSync(join(dir, 'fires')).sort();
    // The oldest fire (id1) is gone; the next two remain. Every other id went to a chat.
    expect(remaining).toEqual(['id3.json', 'id5.json']);
    disp.close();
  });

  it('an action with neither skill nor prompt renders no prompt at all (spawn)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'noop1',
    });
    // Bypasses the REST/RPC-level "must carry a skill, a prompt, or both"
    // gate (jobs/types.ts JobAction refinement) — a direct dispatcher call
    // still has to behave sanely if it's ever reached this way.
    const job = makeJob({ action: { type: 'spawn', hostId: 'd1', folder: '/x' } });
    const result = await disp.dispatch(job, {}, 'cron');
    expect(result.event.type).toBe('chat.spawn_request');
    if (result.event.type === 'chat.spawn_request') {
      expect(result.event.prompt).toBeUndefined();
    }
    disp.close();
  });

  it('an action with neither skill nor prompt renders no prompt at all (ensure)', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'noop2',
    });
    const job = makeJob({
      id: 'j_00000000000000000000000002',
      action: { type: 'continue', hostId: 'd1', folder: '/x' },
    });
    const result = await disp.dispatch(job, {}, 'cron');
    expect(result.event.type).toBe('chat.spawn_request');
    if (result.event.type === 'chat.spawn_request') {
      expect(result.event.prompt).toBeUndefined();
    }
    disp.close();
  });

  it('keyed ensure: different subjects get their own durable chats', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'k',
    });
    const job = makeJob({
      id: 'j_00000000000000000000000020',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/work',
        prompt: 'task {{payload.event_data.id}}',
        key: '{{payload.event_data.id}}',
      },
    });
    await disp.dispatch(job, { payload: { event_data: { id: 'taskA' } } }, 'webhook');
    await disp.dispatch(job, { payload: { event_data: { id: 'taskB' } } }, 'webhook');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    // Two subjects → two chats. Unkeyed, this would have been one chat with a
    // second message appended, mixing two unrelated tasks together.
    expect(spawns).toHaveLength(2);
    expect(
      spawns.map((s) => (s.event.type === 'chat.spawn_request' ? s.event.chatId : '')),
    ).toEqual([
      'jobchat-j_00000000000000000000000020-taskA',
      'jobchat-j_00000000000000000000000020-taskB',
    ]);
    disp.close();
  });

  it('keyed ensure: a second fire for the SAME subject messages that subject’s chat', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'k',
    });
    const job = makeJob({
      id: 'j_00000000000000000000000021',
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/work',
        prompt: 'edit: {{payload.event_data.content}}',
        key: '{{payload.event_data.id}}',
      },
    });
    await disp.dispatch(
      job,
      { payload: { event_data: { id: 'taskA', content: 'build it' } } },
      'cron',
    );
    await landed(link);
    await disp.dispatch(
      job,
      { payload: { event_data: { id: 'taskA', content: 'no, blue' } } },
      'cron',
    );
    expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(1);
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    expect(inputs).toHaveLength(1);
    if (inputs[0]?.event.type === 'chat.input') {
      expect(inputs[0].event.chatId).toBe('jobchat-j_00000000000000000000000021-taskA');
      expect(inputs[0].event.message).toBe('edit: no, blue');
    }
    disp.close();
  });

  describe('shareKey with append generations', () => {
    const setup = (jobs: Job[] = []) => {
      const link = new InProcessHostLink();
      const existing = new Set<string>();
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'k',
        chatExists: (c) => existing.has(c),
        jobs: {
          list: () => jobs,
          get: (id) => jobs.find((j) => j.id === id) ?? null,
          expireOneOff: () => null,
          disable: () => {
            throw new Error('not used');
          },
          onChange: () => () => undefined,
        },
      });
      const action = {
        type: 'continue' as const,
        hostId: 'd1',
        folder: '/work',
        prompt: 'task',
        key: '{{payload.event_data.id}}',
        shareKey: true,
      };
      const fire = (j: ReturnType<typeof makeJob>) =>
        disp.dispatch(j, { payload: { event_data: { id: 'taskA' } } }, 'webhook');
      const lastInputChat = () => {
        const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
        const e = inputs[inputs.length - 1]?.event;
        return e?.type === 'chat.input' ? e.chatId : undefined;
      };
      return { disp, link, existing, action, fire, lastInputChat };
    };

    it('a second job joins the later-generation chat of an append job that reset', async () => {
      const jobs: Job[] = [];
      const { disp, link, existing, action, fire, lastInputChat } = setup(jobs);
      const appender = makeJob({
        id: 'j_00000000000000000000000040',
        action,
        queueing: { mode: 'append', resetAfterMessages: 1 },
      });
      const other = makeJob({ id: 'j_00000000000000000000000041', action });
      jobs.push(appender, other);
      await fire(appender); // g0 spawned
      await fire(appender); // reset -> g1 spawned
      await fire(appender); // reset -> g2 spawned
      const spawned = link.sent.flatMap((s) =>
        s.event.type === 'chat.spawn_request' ? [s.event.chatId] : [],
      );
      expect(spawned).toEqual([
        'jobchat-j_00000000000000000000000040-taskA',
        'jobchat-j_00000000000000000000000040-taskA-g1',
        'jobchat-j_00000000000000000000000040-taskA-g2',
      ]);
      existing.add('jobchat-j_00000000000000000000000040-taskA-g2');
      await landed(link);
      await fire(other);
      expect(lastInputChat()).toBe('jobchat-j_00000000000000000000000040-taskA-g2');
      expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(3);
      disp.close();
    });
  });

  describe('appItem', () => {
    const setup = (tieItem: (item: object, chatId: string) => void) => {
      const link = new InProcessHostLink();
      const order: unknown[] = [];
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        timeZone: () => 'UTC',
        idGenerator: () => 'k',
        tieItem: (item, chatId) => {
          order.push([item, chatId, link.sent.length]);
          tieItem(item, chatId);
        },
      });
      const job = makeJob({
        id: 'j_00000000000000000000000050',
        action: {
          type: 'continue' as const,
          hostId: 'd1',
          folder: '/work',
          prompt: 'x',
          key: '{{payload.id}}',
          appItem: { app: 'To do', id: '{{payload.id}}', title: '{{payload.content}}' },
        },
      });
      return {
        link,
        order,
        disp,
        fire: (payload: object) => disp.dispatch(job, { payload }, 'webhook'),
      };
    };
    const spawns = (link: InProcessHostLink) =>
      link.sent.filter((s) => s.event.type === 'chat.spawn_request');

    it('ties the item before the chat is asked for', async () => {
      const { link, order, disp, fire } = setup(() => undefined);
      await fire({ id: 'taskA', content: 'Bus\n game & more' });
      expect(order).toEqual([
        [
          { app: 'To do', id: 'taskA', title: 'Bus game & more' },
          'jobchat-j_00000000000000000000000050-taskA',
          0,
        ],
      ]);
      expect(spawns(link)).toHaveLength(1);
      disp.close();
    });

    it('starts the chat all the same when the app is gone', async () => {
      const { link, disp, fire } = setup(() => {
        throw new Error('no connected app named To do');
      });
      await fire({ id: 'taskA', content: 'Bus game' });
      expect(spawns(link)).toHaveLength(1);
      disp.close();
    });

    it('is refused when the item would have no title', async () => {
      const { link, order, disp, fire } = setup(() => undefined);
      await fire({ id: 'taskA' });
      expect(order).toEqual([]);
      expect(spawns(link)).toHaveLength(0);
      disp.close();
    });
  });

  it('without shareKey, two jobs on the same subject keep separate chats', async () => {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'k',
    });
    const action = {
      type: 'continue' as const,
      hostId: 'd1',
      folder: '/work',
      prompt: 'x',
      key: '{{payload.event_data.id}}',
    };
    await disp.dispatch(
      makeJob({ id: 'j_00000000000000000000000032', action }),
      { payload: { event_data: { id: 'taskA' } } },
      'webhook',
    );
    await disp.dispatch(
      makeJob({ id: 'j_00000000000000000000000033', action }),
      { payload: { event_data: { id: 'taskA' } } },
      'webhook',
    );
    expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(2);
    disp.close();
  });

  it('keyed ensure: a key that renders empty is REFUSED, never collapsed onto the job-wide chat', async () => {
    const link = new InProcessHostLink();
    const logs = new JobLogs(dir);
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs,
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'k',
    });
    const jobId = 'j_00000000000000000000000022';
    const job = makeJob({
      id: jobId,
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/work',
        prompt: 'go',
        key: '{{payload.event_data.id}}',
      },
    });
    // A manual run's payload carries only `firedAt` — no subject at all.
    const result = await disp.dispatch(job, { payload: { firedAt: 'now' } }, 'manual');
    expect(result.status).toBe('rejected');
    // Nothing was sent anywhere: no spawn onto `jobchat-<jobId>`, no message.
    expect(link.sent).toHaveLength(0);
    // And the refusal is visible where the user looks.
    const runs = readFileSync(join(dir, 'runs', `${jobId}.jsonl`), 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as { status: string; error?: string });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('dispatch-error');
    expect(runs[0]?.error).toContain('rendered empty');
    disp.close();
  });
  // ---------------------------------------------------------------------
  // Run outcomes — spec/08 ## Execution model step 6 + ## Logs. The run is
  // written from what the HOST reports back, never at dispatch time.
  describe('run outcomes come from the host', () => {
    const JOB_ID = 'j_00000000000000000000000099';

    function setup(
      opts: {
        offline?: boolean;
        maxUnackedPerHost?: number;
        ids?: () => string;
      } = {},
    ) {
      const link = new InProcessHostLink();
      if (opts.offline) link.setStatus('offline');
      const logs = new JobLogs(dir);
      const roster = new Set<string>();
      link.onEvent((e) => e.type === 'chat.spawned' && roster.add(e.chatId));
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs,
        hostLink: link,
        logger: silentLogger,
        chatExists: (id) => roster.has(id),
        idGenerator: opts.ids ?? (() => 'fire1'),
        ackTimeoutMs: 50,
        ...(opts.maxUnackedPerHost !== undefined
          ? { maxUnackedPerHost: opts.maxUnackedPerHost }
          : {}),
      });
      return { link, logs, disp };
    }

    it('writes NOTHING at dispatch time — the fire is not ok until the host says so', async () => {
      const { logs, disp } = setup();
      await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      expect(logs.readRuns(JOB_ID)).toHaveLength(0);
      disp.close();
    });

    it('chat.spawned → ok carrying the chatId the host confirmed', async () => {
      const { link, logs, disp } = setup();
      const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      const chatId = (result.event as { chatId: string }).chatId;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('ok');
      expect(runs[0]?.action?.chatId).toBe(chatId);
      expect(runs[0]?.action?.hostId).toBe('d1');
      disp.close();
    });

    it("the host's own error → dispatch-error naming the host, with NO chatId", async () => {
      const { link, logs, disp } = setup();
      const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      const chatId = (result.event as { chatId: string }).chatId;
      await link.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'folder_not_found', message: 'folder does not exist: /work' },
        seq: -1,
      });
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('dispatch-error');
      expect(runs[0]?.error).toContain('d1');
      expect(runs[0]?.error).toContain('folder_not_found');
      expect(runs[0]?.error).toContain('folder does not exist: /work');
      // A fire that never landed must not offer a chat link that 404s.
      expect(runs[0]?.action?.chatId).toBeUndefined();
      expect(runs[0]?.action?.hostId).toBe('d1');
      disp.close();
    });

    it('a host that answers nothing at all → dispatch-error naming it (never a silent ok)', async () => {
      const { link, logs, disp } = setup();
      const sent = link.sent;
      await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      await new Promise((r) => setTimeout(r, 120));
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('dispatch-error');
      expect(runs[0]?.error).toContain('d1');
      expect(sent).toHaveLength(1);
      disp.close();
    });

    it('a chat fire the host never confirms keeps its concurrency slot: a frozen host is not handed the queue', async () => {
      // 24 Dec: a host stalled past the ack window, so each fire in a queue of one was written off and the next
      // sent, and the host, once it caught up, started all of them at once.
      let n = 0;
      const { link, disp } = setup({ ids: () => `fire${(n += 1)}` });
      const job = makeJob({ id: JOB_ID, concurrency: 1 });
      expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('sent');
      expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('queued');
      await new Promise((r) => setTimeout(r, 120));
      await disp.settled();
      expect(link.sent.filter((x) => x.event.type === 'chat.spawn_request')).toHaveLength(1);
      disp.close();
    });

    it('a spawn-action chat error is never retried — a spawn creates its own chat', async () => {
      const { link, disp } = setup();
      const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      const chatId = (result.event as { chatId: string }).chatId;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      await link.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'claude_session_missing', message: 'no session' },
        seq: 3,
      });
      // Nothing to resend: a spawn creates its own chat, so it cannot be the
      // fire that found one with a dead session.
      expect(link.sent.filter((x) => x.event.type === 'chat.input')).toHaveLength(0);
      disp.close();
    });

    it('a bare concurrency limit on a keyed continue applies per key, not job-wide', async () => {
      // 27 Oct: Todoist Inbox triage keyed on the task id with concurrency 1 —
      // one long chat for one task queued every other task's events behind it.
      const { link, disp } = setup();
      const job = makeJob({
        id: JOB_ID,
        concurrency: 1,
        action: {
          type: 'continue',
          hostId: 'd1',
          folder: '/work',
          prompt: 'go',
          key: '{{id}}',
        },
      });
      const a = await disp.dispatch(job, { id: 'A' }, 'webhook');
      expect(a.status).toBe('sent');
      await link.emit({
        type: 'chat.spawned',
        chatId: a.event.chatId as string,
        hostId: 'd1',
        folder: '/work',
      });
      // A different subject runs alongside.
      expect((await disp.dispatch(job, { id: 'B' }, 'webhook')).status).toBe('sent');
      // The same subject lands in its own in-flight chat: delivered, not queued.
      expect((await disp.dispatch(job, { id: 'A' }, 'webhook')).status).toBe('sent');
      disp.close();
    });

    it('chat.input_ack settles a message fire as ok', async () => {
      const { link, logs, disp } = setup();
      await disp.dispatch(
        makeJob({ id: JOB_ID, action: { type: 'message', chatId: 'c_abc', prompt: 'hi' } }),
        {},
        'webhook',
      );
      await link.emit({ type: 'chat.input_ack', chatId: 'c_abc', localId: `job-${JOB_ID}-fire1` });
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('ok');
      expect(runs[0]?.action?.chatId).toBe('c_abc');
      disp.close();
    });

    it('an offline host is buffered against THAT host and logged as pending against it', async () => {
      const { logs, disp } = setup({ offline: true });
      await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'cron');
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('buffered');
      expect(runs[0]?.action?.hostId).toBe('d1');
      // Nothing landed, so nothing to link to.
      expect(runs[0]?.action?.chatId).toBeUndefined();
      disp.close();
    });
  });

  // A fire buffered against a sleeping host used to sit silently for hours.
  // spec/12 § Cron fires while a host is down.
  describe('late fires', () => {
    const MIN = 60_000;
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.UTC(2026, 9, 16, 3, 0, 0));
    });
    afterEach(() => vi.useRealTimers());
    function lateSetup() {
      let n = 0;
      const link = new InProcessHostLink();
      link.setStatus('offline');
      const clock = { advance: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
      const late: Array<{
        hostId: string | null;
        dueAt: number;
        jobNames: string[];
        due: string;
      }> = [];
      const back: Array<string | null> = [];
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => `fire${(n += 1)}`,
        ackTimeoutMs: 50,
        onLate: (info) => late.push(info),
        onHostBack: (id) => back.push(id),
        timeZone: () => 'Europe/Paris',
      });
      return { link, clock, late, back, disp };
    }
    const cronJob = (): Job =>
      makeJob({
        name: 'Daily reset',
        trigger: { type: 'cron', expression: '0 3 * * *', timezone: 'Europe/London' },
      });

    it('reports a host outage once a buffered fire is more than 10 minutes late, and only once', async () => {
      const { clock, late, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      await clock.advance(9 * MIN);
      expect(late).toHaveLength(0);
      await clock.advance(2 * MIN);
      expect(late).toHaveLength(1);
      expect(late[0]).toMatchObject({
        jobNames: ['Daily reset'],
        hostId: 'd1',
        dueAt: Date.UTC(2026, 9, 16, 3, 0, 0),
        due: '05:00 CEST',
      });
      disp.close();
    });

    it('reports one outage for many late fires, then one recovery when the host is back', async () => {
      const { link, clock, late, back, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      await clock.advance(11 * MIN);
      await disp.dispatch(cronJob(), {}, 'cron');
      await clock.advance(5 * MIN);
      expect(late).toHaveLength(1);
      expect(back).toHaveLength(0);
      link.setStatus('online');
      await disp.settled();
      expect(late).toHaveLength(1);
      expect(back).toEqual(['d1']);
      disp.close();
    });

    it('does not report again after a restart', async () => {
      const { clock, late, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      await clock.advance(20 * MIN);
      disp.close();
      const late2: unknown[] = [];
      const link = new InProcessHostLink();
      link.setStatus('offline');
      const disp2 = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        onLate: (i) => late2.push(i),
        timeZone: () => 'Europe/Paris',
      });
      expect(late).toHaveLength(1);
      expect(late2).toHaveLength(0);
      disp2.close();
    });

    it('labels a late spawn "ran late (due HH:MM zone)" in the account zone when the host returns', async () => {
      const { link, clock, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      await clock.advance(6 * 60 * MIN);
      link.setStatus('online');
      await disp.settled();
      expect(link.sent).toHaveLength(1);
      const ev = link.sent[0]!.event as { type: string; name?: string };
      expect(ev.type).toBe('chat.spawn_request');
      // 03:00 UTC on 16 Oct is 05:00 in the account's zone (Paris, CEST), whatever zone the job's cron is in.
      expect(ev.name).toBe('Daily reset — ran late (due 05:00 CEST)');
      expect(ev.name).toBe(serverGolden('job.ran-late.name', ev.name));
      disp.close();
    });

    it('does not label a fire released within 10 minutes', async () => {
      const { link, clock, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      await clock.advance(5 * MIN);
      link.setStatus('online');
      await disp.settled();
      const ev = link.sent[0]!.event as { name?: string };
      expect(ev.name).toBeUndefined();
      disp.close();
    });

    it('marks a late message fire in its text', async () => {
      const { link, clock, disp } = lateSetup();
      await disp.dispatch(
        makeJob({
          name: 'Nudge',
          trigger: { type: 'cron', expression: '0 3 * * *', timezone: 'Europe/London' },
          action: { type: 'message', chatId: 'c_abc', prompt: 'hi' },
        }),
        {},
        'cron',
      );
      await clock.advance(60 * MIN);
      link.setStatus('online');
      await disp.settled();
      // c_abc's host is unknown to this link, so it is addressed to no host and flushes.
      const ev = link.sent[0]!.event as { type: string; message: string };
      expect(ev.type).toBe('chat.input');
      expect(ev.message.startsWith('[Ran late (due 05:00 CEST)')).toBe(true);
      expect(ev.message).toBe(serverGolden('job.ran-late.message', ev.message));
      disp.close();
    });
  });
});

// ---------------------------------------------------------------------------
// Job model (spec/08 § Action)
//
// A job that names no model used to send no `model` field at all, which
// resolved through the HOST's `lastUsedModel` — the model the last chat on that
// host happened to pick. So one throwaway cheap-model chat silently moved
// every unattended job onto it, and it stayed there across deploys, purchases
// and feature work until someone happened to pick something else. The model a
// job runs on is now sent explicitly on every fire.
// ---------------------------------------------------------------------------
describe('JobDispatcher — the model a job runs on', () => {
  let dir: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-disp-model-'));
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function spawnFrom(job: Job, defaultModel?: () => string | undefined) {
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
      ...(defaultModel ? { defaultModel } : {}),
    });
    await disp.dispatch(job, { firedAt: '2026-01-01' }, 'cron');
    const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request');
    disp.close();
    return sent?.event.type === 'chat.spawn_request' ? sent.event : undefined;
  }

  it('sends the account default when the job pins no model of its own', async () => {
    const event = await spawnFrom(makeJob(), () => 'claude-opus-5');
    expect(event?.model).toBe('claude-opus-5');
  });

  it("keeps the job's OWN model — the account default never overrides a pinned one", async () => {
    const event = await spawnFrom(
      makeJob({
        action: {
          type: 'spawn',
          hostId: 'd1',
          folder: '/work',
          prompt: 'go',
          model: 'claude-haiku-4-5-20251001',
        },
      }),
      () => 'claude-opus-5',
    );
    expect(event?.model).toBe('claude-haiku-4-5-20251001');
  });

  it('sends the account default for an `ensure` action too — the same drift applied there', async () => {
    const event = await spawnFrom(
      makeJob({ action: { type: 'continue', hostId: 'd1', folder: '/work', prompt: 'go' } }),
      () => 'claude-opus-5',
    );
    expect(event?.model).toBe('claude-opus-5');
  });

  it('sends NO model field with no settings store wired, rather than inventing an id', async () => {
    const event = await spawnFrom(makeJob());
    expect(event).toBeDefined();
    expect(event && 'model' in event).toBe(false);
  });
});

describe('JobDispatcher — followers', () => {
  const LEAD = 'j_00000000000000000000000050';
  const FOLLOWER = 'j_00000000000000000000000051';
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-follow-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fires the jobs that follow a settled one as the job store changes, without scanning every job', async () => {
    const lead = makeJob({ id: LEAD });
    const follower = makeJob({ id: FOLLOWER, trigger: { type: 'follows', jobId: LEAD } });
    const stored = new Map([
      [LEAD, lead],
      [FOLLOWER, follower],
    ]);
    const listeners: Array<
      (e: { type: 'updated'; job: Job } | { type: 'deleted'; id: string }) => void
    > = [];
    const list = vi.fn(() => [...stored.values()]);
    const link = new InProcessHostLink();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      jobs: {
        list,
        get: (id) => stored.get(id) ?? null,
        expireOneOff: () => null,
        disable: () => {
          throw new Error('not used');
        },
        onChange: (l) => (listeners.push(l), () => undefined),
      },
    });
    const settle = async (): Promise<void> => {
      const chat = link.sent
        .flatMap((s) => (s.event.type === 'chat.spawn_request' ? [s.event.chatId] : []))
        .at(-1);
      await link.emit({
        type: 'chat.spawned',
        chatId: chat as string,
        hostId: 'd1',
        folder: '/work',
      });
      await disp.settled();
    };
    const spawns = (): number =>
      link.sent.filter((s) => s.event.type === 'chat.spawn_request').length;
    expect(list).toHaveBeenCalledTimes(1);

    await disp.dispatch(lead, {}, 'cron');
    await settle();
    expect(spawns()).toBe(2);

    const retargeted = { ...follower, trigger: { type: 'follows' as const, jobId: 'j_other' } };
    stored.set(FOLLOWER, retargeted);
    for (const l of listeners) l({ type: 'updated', job: retargeted });
    await disp.dispatch(lead, {}, 'cron');
    await settle();
    expect(spawns()).toBe(3);
    expect(list).toHaveBeenCalledTimes(1);
    disp.close();
  });
});
