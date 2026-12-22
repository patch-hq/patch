// Group 9B: dispatcher — mustache substitution, host online vs offline,
// pending buffer + flush, cap enforcement.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { serverGolden } from './golden/index.js';
import { JobLogs } from '../src/jobs/logs.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '../src/jobs/types.js';
import type { GoalSetInput } from '@patch/wire';
import type { Job } from '../src/jobs/types.js';

// Paths that the mocked fs calls below should fail for — set per-test,
// cleared in afterEach. Everything else delegates to the real fs module.
// This lets us deterministically exercise the fs-error catch branches in
// dispatcher.ts (readFileSync/rmSync failures on the pending-buffer files)
// without racy real-world filesystem tricks.
const GOALS: GoalSetInput = {
  goals: [{ id: 'g1', title: 'Ship the release by Friday', instructions: '', items: [] }],
};
const failReadFileFor = new Set<string>();
const failRmFor = new Set<string>();

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      const path = String(args[0]);
      if (failReadFileFor.has(path)) throw new Error(`mocked read failure: ${path}`);
      return actual.readFileSync(...args);
    },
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
const { renderPrompt } = await import('../src/jobs/fire-prompt.js');

// A dispatcher keeps retry timers and queued pumps alive until closed; one a
// test never closed would scan its data dir after afterEach has deleted it.
const { JobDispatcher: BaseJobDispatcher } = { JobDispatcher };
const opened: Array<InstanceType<typeof BaseJobDispatcher>> = [];
class TrackedJobDispatcher extends BaseJobDispatcher {
  constructor(...args: ConstructorParameters<typeof BaseJobDispatcher>) {
    super(...args);
    opened.push(this);
  }
}
afterEach(async () => {
  for (const d of opened.splice(0)) d.close();
});

const silentLogger = pino({ level: 'silent' });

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

  // The gate the notifier reads hangs off the chatId → jobId link, so a job
  // that silences its doorbell must still RECORD that link — otherwise the
  // option would be unreadable at settle time (and the chat would drop out of
  // `▸ Automations` too).
  it('a silenced job still records its chatId → jobId link', async () => {
    const link = new InProcessHostLink();
    const recorded: Array<[string, string]> = [];
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'chat-silenced',
      chatLinks: { get: () => null, record: (chatId, jobId) => recorded.push([chatId, jobId]) },
    });
    const job = makeJob({
      id: 'j_00000000000000000000S1ZENT',
      action: {
        type: 'spawn',
        hostId: 'd1',
        folder: '/work',
        prompt: 'go',
        notifyOnComplete: false,
      },
    });
    await disp.dispatch(job, {}, 'cron');
    expect(recorded).toEqual([['chat-silenced', 'j_00000000000000000000S1ZENT']]);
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

  it('spawn action records the chatId → jobId link (sidebar Automations group, spec/08 § Action)', async () => {
    const link = new InProcessHostLink();
    const recorded: Array<[string, string]> = [];
    const chatLinks = { record: (chatId: string, jobId: string) => recorded.push([chatId, jobId]) };
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fixed1',
      chatLinks,
    });
    await disp.dispatch(makeJob(), { firedAt: '2026-01-01' }, 'cron');
    expect(recorded).toEqual([['fixed1', 'j_00000000000000000000000012']]);
    disp.close();
  });

  it('message action does NOT record a chat link (delivers into a chat the user already owns)', async () => {
    const link = new InProcessHostLink();
    const recorded: Array<[string, string]> = [];
    const chatLinks = { record: (chatId: string, jobId: string) => recorded.push([chatId, jobId]) };
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
      chatLinks,
    });
    await disp.dispatch(
      makeJob({ action: { type: 'message', chatId: 'c_abc', prompt: 'hi' } }),
      {},
      'cron',
    );
    expect(recorded).toEqual([]);
    disp.close();
  });

  // This used to assert the OPPOSITE — that an ensure chat records no link,
  // "a durable chat the user is meant to find and follow, not background
  // automation". That reasoning stopped holding when `ensure` gained `hidden`
  // (spec/08 ## Action): a hidden ensure chat is out of the inbox, so without a
  // link it would be in Archived and in no Automations row either — invisible
  // in a way a hidden SPAWN never is.
  it('ensure action records the chatId → jobId link on every fire, so a hidden ensure chat is still watchable in Automations', async () => {
    const link = new InProcessHostLink();
    const recorded: Array<[string, string]> = [];
    const chatLinks = { record: (chatId: string, jobId: string) => recorded.push([chatId, jobId]) };
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'fid',
      chatLinks,
    });
    const job = makeJob({
      action: {
        type: 'continue',
        hostId: 'd1',
        folder: '/persist',
        prompt: 'tick',
        startHidden: true,
      },
    });
    await disp.dispatch(job, {}, 'cron');
    // Re-asserted on the delivering fires too: a chat created before this
    // existed would otherwise never gain its tag. `record` is idempotent.
    await disp.dispatch(job, {}, 'cron');
    const chatId = 'jobchat-j_00000000000000000000000012';
    expect(recorded).toEqual([
      [chatId, 'j_00000000000000000000000012'],
      [chatId, 'j_00000000000000000000000012'],
    ]);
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
    expect(readdirSync(join(dir, 'pending')).filter((n) => n.endsWith('.jsonl'))).toHaveLength(2);

    // Flip online — flush should fire.
    link.setStatus('online');
    await disp.settled();
    expect(link.sent.length).toBe(2);
    expect(readdirSync(join(dir, 'pending')).filter((n) => n.endsWith('.jsonl'))).toHaveLength(0);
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
    const remaining = readdirSync(join(dir, 'pending'))
      .filter((n) => n.startsWith('j_00000000000000000000000013-'))
      .sort();
    expect(remaining.length).toBe(2);
    // Oldest (id1) should be gone; id2 + id3 remain.
    expect(remaining.find((n) => n.includes('id1'))).toBeUndefined();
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
      'webhook',
    );
    await disp.dispatch(
      job,
      { payload: { event_data: { id: 'taskA', content: 'no, blue' } } },
      'webhook',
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

  it('shareKey: a second job fire for the same subject continues the first job’s chat, not a new one', async () => {
    const link = new InProcessHostLink();
    const links = new Map<string, string>();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'k',
      chatLinks: {
        record: (c, j) => void links.set(c, j),
        get: (c) => links.get(c) ?? null,
        chatIds: () => [...links.keys()],
      },
    });
    const action = {
      type: 'continue' as const,
      hostId: 'd1',
      folder: '/work',
      prompt: 'task {{payload.event_data.id}}',
      key: '{{payload.event_data.id}}',
      shareKey: true,
    };
    const triage = makeJob({ id: 'j_00000000000000000000000030', action });
    const admin = makeJob({ id: 'j_00000000000000000000000031', action });
    // One comment on the task, then the task moves project: two jobs fire.
    await disp.dispatch(triage, { payload: { event_data: { id: 'taskA' } } }, 'webhook');
    await disp.dispatch(admin, { payload: { event_data: { id: 'taskA' } } }, 'webhook');
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    expect(spawns).toHaveLength(1);
    const inputs = link.sent.filter((s) => s.event.type === 'chat.input');
    expect(inputs).toHaveLength(1);
    if (inputs[0]?.event.type === 'chat.input') {
      expect(inputs[0].event.chatId).toBe('jobchat-j_00000000000000000000000030-taskA');
    }
    // A different task is still its own chat.
    await disp.dispatch(admin, { payload: { event_data: { id: 'taskB' } } }, 'webhook');
    expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(2);
    disp.close();
  });

  describe('shareKey with append generations', () => {
    const setup = () => {
      const link = new InProcessHostLink();
      const links = new Map<string, string>();
      const existing = new Set<string>();
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'k',
        chatExists: (c) => existing.has(c),
        chatLinks: {
          record: (c, j) => void links.set(c, j),
          get: (c) => links.get(c) ?? null,
          chatIds: () => [...links.keys()],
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
      return { disp, link, links, existing, action, fire, lastInputChat };
    };

    it('a second job joins the later-generation chat of an append job that reset', async () => {
      const { disp, link, action, fire, lastInputChat } = setup();
      const appender = makeJob({
        id: 'j_00000000000000000000000040',
        action,
        queueing: { mode: 'append', resetAfterMessages: 1 },
      });
      const other = makeJob({ id: 'j_00000000000000000000000041', action });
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
      await fire(other);
      expect(lastInputChat()).toBe('jobchat-j_00000000000000000000000040-taskA-g2');
      expect(link.sent.filter((s) => s.event.type === 'chat.spawn_request')).toHaveLength(3);
      disp.close();
    });

    it('refuses rather than guessing when two jobs tie on the highest generation', async () => {
      const { disp, link, links, existing, action, fire } = setup();
      links.set('jobchat-j_00000000000000000000000050-taskA', 'j_00000000000000000000000050');
      links.set('jobchat-j_00000000000000000000000051-taskA', 'j_00000000000000000000000051');
      existing.add('jobchat-j_00000000000000000000000050-taskA');
      existing.add('jobchat-j_00000000000000000000000051-taskA');
      const third = makeJob({ id: 'j_00000000000000000000000052', action });
      const before = link.sent.length;
      await fire(third);
      const sent = link.sent.slice(before);
      expect(sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(0);
      disp.close();
    });
  });

  it('without shareKey, two jobs on the same subject keep separate chats', async () => {
    const link = new InProcessHostLink();
    const links = new Map<string, string>();
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => 'k',
      chatLinks: {
        record: (c, j) => void links.set(c, j),
        get: (c) => links.get(c) ?? null,
        chatIds: () => [...links.keys()],
      },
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

  it('flush() called directly while offline is a no-op (public API guard)', async () => {
    const link = new InProcessHostLink();
    link.setStatus('offline');
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      hostLink: link,
      logger: silentLogger,
      logs: new JobLogs(dir),
    });
    expect(disp.flush()).toEqual({ flushed: 0 });
    disp.close();
  });

  it('listPendingForJob skips an empty pending file (no non-blank first line)', async () => {
    const link = new InProcessHostLink();
    link.setStatus('offline');
    let counter = 0;
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      pendingCapPerJob: 5,
      idGenerator: () => `id${++counter}`,
    });
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000010' }), { firedAt: 'a' }, 'cron');
    writeFileSync(join(dir, 'pending', 'j_00000000000000000000000010-id1.jsonl'), '', 'utf8');
    // A second dispatch re-triggers enforceCap -> listPendingForJob, which
    // must skip the now-empty file rather than throwing.
    await expect(
      disp.dispatch(makeJob({ id: 'j_00000000000000000000000010' }), { firedAt: 'b' }, 'cron'),
    ).resolves.toBeDefined();
    disp.close();
  });

  it('flush skips a non-.jsonl stray file and an empty .jsonl file in the pending dir', async () => {
    const link = new InProcessHostLink();
    link.setStatus('offline');
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      hostLink: link,
      logger: silentLogger,
      logs: new JobLogs(dir),
    });
    await disp.dispatch(makeJob({ id: 'j_00000000000000000000000011' }), { firedAt: 'a' }, 'cron');
    writeFileSync(join(dir, 'pending', '.DS_Store'), 'not jsonl at all', 'utf8');
    writeFileSync(join(dir, 'pending', 'j_00000000000000000000000011-empty.jsonl'), '', 'utf8');
    link.setStatus('online');
    await disp.settled();
    // The real entry still flushed; the stray + empty files didn't crash it.
    expect(link.sent.some((s) => s.event.type === 'chat.spawn_request')).toBe(true);
    disp.close();
  });

  describe('fs error resilience (mocked fs failures)', () => {
    afterEach(async () => {
      failReadFileFor.clear();
      failRmFor.clear();
    });

    it('enforceCap logs and continues when removing the overflowed entry fails', async () => {
      const link = new InProcessHostLink();
      link.setStatus('offline');
      let counter = 0;
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        pendingCapPerJob: 1,
        idGenerator: () => `id${++counter}`,
      });
      await disp.dispatch(
        makeJob({ id: 'j_00000000000000000000000009' }),
        { firedAt: 'a' },
        'cron',
      );
      const oldestPath = join(dir, 'pending', 'j_00000000000000000000000009-id1.jsonl');
      failRmFor.add(oldestPath);
      // Second dispatch pushes entries.length (2) past cap (1), triggering
      // enforceCap's rmSync of the oldest — which we've made fail.
      await expect(
        disp.dispatch(makeJob({ id: 'j_00000000000000000000000009' }), { firedAt: 'b' }, 'cron'),
      ).resolves.toBeDefined();
      // The (now-unremovable) oldest file is still on disk.
      expect(
        readdirSync(join(dir, 'pending')).filter((n) =>
          n.startsWith('j_00000000000000000000000009-'),
        ),
      ).toContain('j_00000000000000000000000009-id1.jsonl');
      disp.close();
    });

    it('listPendingForJob skips an entry it cannot read (does not throw, cap still enforced on the rest)', async () => {
      const link = new InProcessHostLink();
      link.setStatus('offline');
      let counter = 0;
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        pendingCapPerJob: 5,
        idGenerator: () => `id${++counter}`,
      });
      await disp.dispatch(
        makeJob({ id: 'j_00000000000000000000000006' }),
        { firedAt: 'a' },
        'cron',
      );
      const unreadablePath = join(dir, 'pending', 'j_00000000000000000000000006-id1.jsonl');
      failReadFileFor.add(unreadablePath);
      await expect(
        disp.dispatch(makeJob({ id: 'j_00000000000000000000000006' }), { firedAt: 'b' }, 'cron'),
      ).resolves.toBeDefined();
      disp.close();
    });

    it('listPendingForJob skips a malformed (non-JSON) pending entry without throwing', async () => {
      const link = new InProcessHostLink();
      link.setStatus('offline');
      let counter = 0;
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        pendingCapPerJob: 5,
        idGenerator: () => `id${++counter}`,
      });
      await disp.dispatch(
        makeJob({ id: 'j_00000000000000000000000004' }),
        { firedAt: 'a' },
        'cron',
      );
      // Overwrite the just-written entry with garbage — simulates a
      // corrupted pending file (e.g. truncated write from a crash).
      writeFileSync(
        join(dir, 'pending', 'j_00000000000000000000000004-id1.jsonl'),
        'not json at all\n',
        'utf8',
      );
      await expect(
        disp.dispatch(makeJob({ id: 'j_00000000000000000000000004' }), { firedAt: 'b' }, 'cron'),
      ).resolves.toBeDefined();
      disp.close();
    });

    it('flush logs and continues when removing a flushed entry fails', async () => {
      const link = new InProcessHostLink();
      link.setStatus('offline');
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        hostLink: link,
        logger: silentLogger,
        logs: new JobLogs(dir),
      });
      await disp.dispatch(
        makeJob({ id: 'j_00000000000000000000000007' }),
        { firedAt: 'a' },
        'cron',
      );
      const files = readdirSync(join(dir, 'pending')).filter((n) =>
        n.startsWith('j_00000000000000000000000007-'),
      );
      expect(files).toHaveLength(1);
      failRmFor.add(join(dir, 'pending', files[0]!));
      link.setStatus('online');
      await disp.settled();
      // The flush triggered by the online transition should not throw even
      // though removing the just-flushed file fails.
      expect(link.sent.some((s) => s.event.type === 'chat.spawn_request')).toBe(true);
      disp.close();
    });

    it('flush skips an entry it cannot read, and a malformed entry, without throwing', async () => {
      const link = new InProcessHostLink();
      link.setStatus('offline');
      let counter = 0;
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => `id${++counter}`,
      });
      await disp.dispatch(
        makeJob({ id: 'j_00000000000000000000000005' }),
        { firedAt: 'a' },
        'cron',
      );
      await disp.dispatch(
        makeJob({ id: 'j_00000000000000000000000001' }),
        { firedAt: 'b' },
        'cron',
      );
      failReadFileFor.add(join(dir, 'pending', 'j_00000000000000000000000005-id1.jsonl'));
      writeFileSync(
        join(dir, 'pending', 'j_00000000000000000000000001-id2.jsonl'),
        'not json at all\n',
        'utf8',
      );
      // flush() no-ops unless the host is online — flipping status here
      // triggers the real flush path (same as production's reconnect flow).
      expect(() => link.setStatus('online')).not.toThrow();
      disp.close();
    });
  });
  // ---------------------------------------------------------------------
  // Run outcomes — spec/08 ## Execution model step 6 + ## Logs. The run is
  // written from what the HOST reports back, never at dispatch time.
  describe('run outcomes come from the host', () => {
    const JOB_ID = 'j_00000000000000000000000099';

    function setup(
      opts: {
        offline?: boolean;
        ackRetries?: number;
        maxUnackedPerHost?: number;
        ids?: () => string;
      } = {},
    ) {
      const link = new InProcessHostLink();
      if (opts.offline) link.setStatus('offline');
      const logs = new JobLogs(dir);
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs,
        hostLink: link,
        logger: silentLogger,
        idGenerator: opts.ids ?? (() => 'fire1'),
        ackTimeoutMs: 50,
        ackRetryDelayMs: 10,
        ...(opts.ackRetries !== undefined ? { ackRetries: opts.ackRetries } : {}),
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
      const chatId = result.event.chatId as string;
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
      const chatId = result.event.chatId as string;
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

    it('a host that answers nothing at all → dispatch-error naming it once the resends run out (never a silent ok)', async () => {
      const { link, logs, disp } = setup({ ackRetries: 0 });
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

    it('an unanswered fire is sent again, and settles ok when the host answers the resend', async () => {
      // Plenty of resends and a polled wait, so a loaded CI box that fires timers late
      // cannot exhaust the retries before the host answers.
      const { link, logs, disp } = setup({ ackRetries: 50 });
      try {
        const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
        const chatId = result.event.chatId as string;
        const deadline = Date.now() + 5000;
        while (link.sent.length < 2 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }
        // Nothing is recorded as failed while a resend is still to come.
        expect(logs.readRuns(JOB_ID)).toHaveLength(0);
        expect(link.sent.length).toBeGreaterThanOrEqual(2);
        await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
        const runs = logs.readRuns(JOB_ID);
        expect(runs).toHaveLength(1);
        expect(runs[0]?.status).toBe('ok');
      } finally {
        disp.close();
      }
    });

    it('goes on retrying until the resends are spent: 1 send + N resends, then one dispatch-error', async () => {
      const { link, logs, disp } = setup({ ackRetries: 2 });
      const sent = link.sent;
      await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      // Polled, not a fixed sleep, so a loaded CI box that fires timers late still gets there.
      const deadline = Date.now() + 5000;
      while (logs.readRuns(JOB_ID).length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(sent).toHaveLength(3);
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('dispatch-error');
      disp.close();
    });

    it('a resend that cannot be written is recorded as a dispatch-error, not thrown out of the timer', async () => {
      // Thrown from the timer it exited the server, with the fire already
      // taken off the waiting list and no run recorded.
      const { logs, disp } = setup({ ackRetries: 2 });
      const unhandled: unknown[] = [];
      const onUncaught = (e: unknown): void => {
        unhandled.push(e);
      };
      process.on('uncaughtException', onUncaught);
      try {
        await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
        chmodSync(join(dir, 'pending'), 0o500);
        const deadline = Date.now() + 5000;
        while (logs.readRuns(JOB_ID).length === 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }
        expect(unhandled).toEqual([]);
        const runs = logs.readRuns(JOB_ID);
        expect(runs).toHaveLength(1);
        expect(runs[0]?.status).toBe('dispatch-error');
      } finally {
        chmodSync(join(dir, 'pending'), 0o700);
        process.off('uncaughtException', onUncaught);
        disp.close();
      }
    });

    it('releases a buffered backlog a few at a time, each answer freeing the next', async () => {
      let id = 0;
      const { link, logs, disp } = setup({
        offline: true,
        maxUnackedPerHost: 2,
        ackRetries: 0,
        ids: () => `fire${++id}`,
      });
      const sent = (): Array<{ chatId?: string }> => link.sent.map((x) => x.event);
      for (let i = 0; i < 5; i++) await disp.dispatch(makeJob({ id: JOB_ID }), { n: i }, 'webhook');
      expect(sent()).toHaveLength(0);
      link.setStatus('online');
      disp.flush();
      expect(sent()).toHaveLength(2);
      // One answer frees exactly one place.
      await link.emit({
        type: 'chat.spawned',
        chatId: sent()[0]?.chatId as string,
        hostId: 'd1',
        folder: '/work',
      });
      await new Promise((r) => setTimeout(r, 5));
      expect(sent()).toHaveLength(3);
      let answered = 1;
      while (answered < 5) {
        await link.emit({
          type: 'chat.spawned',
          chatId: sent()[answered]?.chatId as string,
          hostId: 'd1',
          folder: '/work',
        });
        answered += 1;
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(sent()).toHaveLength(5);
      expect(logs.readRuns(JOB_ID).filter((r) => r.status === 'ok')).toHaveLength(5);
      disp.close();
    });

    // An `ensure` chat is durable: its Claude session can be gone (host
    // restart, pruned transcript, a run the spend limit killed) while the chat
    // still holds turns. The host refuses to resume into a fresh contextless
    // session and marks the chat `errored` — which is exactly the state its own
    // pre-flight lets the NEXT turn start fresh from. A person supplies that
    // next turn by typing again; a job has nobody to type, so the dispatcher
    // does it. Without this, 20 Todoist tasks sat untouched for days with the
    // failure only in a run log nobody reads.
    it('an ensure fire whose chat lost its session is retried once, and starts fresh', async () => {
      const { link, logs, disp } = setup();
      const job = makeJob({
        id: JOB_ID,
        concurrency: 1,
        action: { type: 'continue', hostId: 'd1', folder: '/work', prompt: 'go' },
      });
      // First fire creates the durable chat.
      const first = await disp.dispatch(job, {}, 'webhook');
      const chatId = first.event.chatId as string;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      // Second fire appends to it — this is the one that can hit the guard.
      const second = await disp.dispatch(job, {}, 'webhook');
      const inputsBefore = link.sent.filter((x) => x.event.type === 'chat.input').length;
      expect(inputsBefore).toBe(1);
      // The host ACCEPTS the input, so the fire settles `ok`. The session is
      // only found missing when the turn actually runs, a moment later — which
      // is why this arrives as a chat error and not as the fire's own failure.
      await link.emit({
        type: 'chat.input_ack',
        chatId,
        localId: (second.event as { localId: string }).localId,
      });

      await link.emit({
        type: 'chat.error',
        chatId,
        error: {
          code: 'claude_session_missing',
          message:
            'chat has no claudeSessionId to resume; refusing to start a fresh contextless session',
        },
        seq: 4,
      });

      // The work is re-sent rather than dropped.
      await disp.settled();
      const inputs = link.sent.filter((x) => x.event.type === 'chat.input');
      expect(inputs).toHaveLength(2);
      // A fresh localId, because the host dedupes on it and the refused
      // delivery already consumed the original.
      const ids = inputs.map((x) => (x.event.type === 'chat.input' ? x.event.localId : ''));
      expect(new Set(ids).size).toBe(2);
      // The run log says the failure happened AND that it is being retried —
      // a silent recovery would be as hard to diagnose as a silent failure.
      const err = logs.readRuns(JOB_ID).find((r) => r.status === 'chat-error');
      expect(err?.error).toContain('claude_session_missing');
      expect(err?.error).toContain('retried once');
      disp.close();
    });

    it('a chat that stays session-less is retried once and then left alone', async () => {
      const { link, disp } = setup();
      const job = makeJob({
        id: JOB_ID,
        action: { type: 'continue', hostId: 'd1', folder: '/work', prompt: 'go' },
      });
      const first = await disp.dispatch(job, {}, 'webhook');
      const chatId = first.event.chatId as string;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      const second = await disp.dispatch(job, {}, 'webhook');
      await link.emit({
        type: 'chat.input_ack',
        chatId,
        localId: (second.event as { localId: string }).localId,
      });

      const fail = async (): Promise<void> =>
        await link.emit({
          type: 'chat.error',
          chatId,
          error: { code: 'claude_session_missing', message: 'no session' },
          seq: 4,
        });
      await fail();
      await fail();
      await fail();
      await disp.settled();
      // Exactly one retry: the original delivery plus one resend. A chat that
      // is broken for some other reason must not be hammered forever.
      expect(link.sent.filter((x) => x.event.type === 'chat.input')).toHaveLength(2);
      disp.close();
    });

    it('a continue fire into a chat its host no longer has spawns it again instead of dropping the work', async () => {
      const { link, disp } = setup();
      const job = makeJob({
        id: JOB_ID,
        action: { type: 'continue', hostId: 'd1', folder: '/work', prompt: 'go' },
      });
      await disp.dispatch(job, {}, 'webhook');
      const chatId = (link.sent[0]?.event as { chatId: string }).chatId;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      await disp.dispatch(job, {}, 'webhook');
      expect(link.sent.at(-1)?.event.type).toBe('chat.input');

      await link.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'chat_not_found', message: `no such chat: ${chatId}` },
        seq: 4,
      });

      await disp.settled();
      const spawns = link.sent.filter((x) => x.event.type === 'chat.spawn_request');
      expect(spawns).toHaveLength(2);
      expect((spawns[1]?.event as { chatId: string }).chatId).toBe(chatId);
      disp.close();
    });

    it('a spawn-action chat error is never retried — a spawn creates its own chat', async () => {
      const { link, disp } = setup();
      const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      const chatId = result.event.chatId as string;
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

    it('a chat that lands and THEN dies is recorded against its job (chat-error)', async () => {
      // The 2026-08-26 failure: nine spawns landed fine and every chat died on
      // its first turn to a usage limit. Each fire read `ok` forever, so the
      // run log showed nine healthy fires and no one looked again for two days.
      const { link, logs, disp } = setup();
      const result = await disp.dispatch(makeJob({ id: JOB_ID, concurrency: 1 }), {}, 'webhook');
      const chatId = result.event.chatId as string;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      expect(logs.readRuns(JOB_ID)).toHaveLength(1);

      // Same chat, later: its first turn throws.
      await link.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'sdk_error', message: "You've hit your limit \u00b7 resets 5pm (UTC)" },
        seq: 3,
      });

      // readRuns is newest-first: the ok stands, and the failure is added.
      const runs = logs.readRuns(JOB_ID);
      expect(runs).toHaveLength(2);
      expect(runs[0]?.status).toBe('chat-error');
      expect(runs[0]?.error).toContain(chatId);
      expect(runs[0]?.error).toContain('hit your limit');
      expect(runs[0]?.action?.chatId).toBe(chatId);
      expect(runs[1]?.status).toBe('ok');
      disp.close();
    });

    it('attributes a failed chat through the job link when the job holds no slot', async () => {
      // No concurrency limit means no slot (acquireSlot), so the link store is
      // the only thing that still knows whose chat this was.
      const links = new Map<string, string>();
      const link = new InProcessHostLink();
      const logs = new JobLogs(dir);
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs,
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'fire1',
        ackTimeoutMs: 50,
        chatLinks: {
          record: (chatId: string, jobId: string) => links.set(chatId, jobId),
          get: (chatId: string) => links.get(chatId) ?? null,
        },
      });
      const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'webhook');
      const chatId = result.event.chatId as string;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      await link.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'sdk_error', message: 'socket hang up' },
        seq: 3,
      });
      const runs = logs.readRuns(JOB_ID);
      expect(runs[0]?.status).toBe('chat-error');
      expect(runs[0]?.error).toContain('socket hang up');
      disp.close();
    });

    it('reads the fire\u2019s own trigger back off its run row when the job holds no slot', async () => {
      // Without a slot the trigger used to be guessed as `manual`, so a 03:00
      // cron fire whose chat died read as someone's click in the run log.
      const links = new Map<string, string>();
      const link = new InProcessHostLink();
      const logs = new JobLogs(dir);
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs,
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'fire1',
        ackTimeoutMs: 50,
        chatLinks: {
          record: (chatId: string, jobId: string) => links.set(chatId, jobId),
          get: (chatId: string) => links.get(chatId) ?? null,
        },
      });
      const result = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'cron');
      const chatId = result.event.chatId as string;
      await link.emit({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
      await link.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'sdk_error', message: 'socket hang up' },
        seq: 3,
      });
      const runs = logs.readRuns(JOB_ID);
      expect(runs[0]?.status).toBe('chat-error');
      expect(runs[0]?.trigger).toBe('cron');
      expect(runs[0]?.action?.type).toBe('spawn');
      expect(runs[0]?.action?.folder).toBe('/work');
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

    it('a fire queued for host X is NOT released because host Y came online', async () => {
      const link = new InProcessHostLink();
      link.setHostId('other-host');
      const logs = new JobLogs(dir);
      const disp = new TrackedJobDispatcher({
        dataDir: dir,
        logs,
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'fire2',
        ackTimeoutMs: 50,
      });
      // 'd1' (the action's host) is NOT the host on this link.
      const res = await disp.dispatch(makeJob({ id: JOB_ID }), {}, 'cron');
      expect(res.status).toBe('buffered');
      expect(disp.flush()).toEqual({ flushed: 0 });
      expect(link.sent).toHaveLength(0);
      disp.close();
    });
  });

  // A fire buffered against a sleeping host used to sit silently for hours.
  // spec/12 § Cron fires while a host is down.
  describe('late fires', () => {
    const MIN = 60_000;
    function lateSetup() {
      let n = 0;
      const link = new InProcessHostLink();
      link.setStatus('offline');
      const clock = { now: Date.UTC(2026, 9, 16, 3, 0, 0) };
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
        nowMs: () => clock.now,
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
      clock.now += 9 * MIN;
      disp.checkLate();
      expect(late).toHaveLength(0);
      clock.now += 2 * MIN;
      disp.checkLate();
      disp.checkLate();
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
      clock.now += 11 * MIN;
      disp.checkLate();
      await disp.dispatch(cronJob(), {}, 'cron');
      clock.now += 5 * MIN;
      disp.checkLate();
      disp.checkLate();
      expect(late).toHaveLength(1);
      expect(back).toHaveLength(0);
      link.setStatus('online');
      await disp.settled();
      disp.checkLate();
      disp.checkLate();
      expect(late).toHaveLength(1);
      expect(back).toEqual(['d1']);
      disp.close();
    });

    it('does not report again after a restart', async () => {
      const { clock, late, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      clock.now += 20 * MIN;
      disp.checkLate();
      disp.close();
      const late2: unknown[] = [];
      const link = new InProcessHostLink();
      link.setStatus('offline');
      const disp2 = new TrackedJobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        nowMs: () => clock.now,
        onLate: (i) => late2.push(i),
        timeZone: () => 'Europe/Paris',
      });
      disp2.checkLate();
      expect(late).toHaveLength(1);
      expect(late2).toHaveLength(0);
      disp2.close();
    });

    it('labels a late spawn "ran late (due HH:MM zone)" in the account zone when the host returns', async () => {
      const { link, clock, disp } = lateSetup();
      await disp.dispatch(cronJob(), {}, 'cron');
      clock.now += 6 * 60 * MIN;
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
      clock.now += 5 * MIN;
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
      clock.now += 60 * MIN;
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

// 2026-09-29: the chat mirror is empty after a server restart until each host
// re-announces its chats. An `ensure` firing in that window read its durable
// chat as missing and sent a spawn for an id the host already had — which the
// host refuses as a duplicate, losing the fire. A miss on a host that has not
// reported is "unknown": the fire waits, and is decided once the host reports.
describe('JobDispatcher — ensure before its host has reported', () => {
  let dir: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-jobs-ensure-sync-'));
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
  });

  const job = makeJob({
    id: 'j_0000000000000000000000ENSR',
    action: { type: 'continue', hostId: 'd1', folder: '/persist', prompt: 'tick' },
  });
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  function setup(state: { reported: boolean; exists: boolean }, link = new InProcessHostLink()) {
    let n = 0;
    const disp = new TrackedJobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => `fid${++n}`,
      chatExists: () => state.exists,
      hostReported: (id) => id === 'd1' && state.reported,
    });
    const types = (): string[] => link.sent.map((s) => s.event.type);
    return { link, disp, types };
  }

  it('holds the fire, then delivers INTO the chat the host reports — no spawn', async () => {
    const state = { reported: false, exists: false };
    const { link, disp, types } = setup(state);
    const result = await disp.dispatch(job, {}, 'cron');
    expect(result.status).toBe('buffered');
    expect(types()).toEqual([]);

    // The host re-announces its chats; the durable one is among them.
    state.reported = true;
    state.exists = true;
    await link.emit({ type: 'folders.list', hostId: 'd1', roots: [], recent: [] });
    await tick();
    expect(types()).toEqual(['chat.input']);
    const input = link.sent[0]!.event;
    expect(input.type === 'chat.input' && input.message).toBe('tick');
    disp.close();
  });

  it('spawns once when the host reports and the chat really is not there', async () => {
    const state = { reported: false, exists: false };
    const { link, disp, types } = setup(state);
    await disp.dispatch(job, {}, 'cron');
    await disp.dispatch(job, {}, 'cron');
    expect(types()).toEqual([]);

    state.reported = true;
    await link.emit({ type: 'folders.list', hostId: 'd1', roots: [], recent: [] });
    await tick();
    // The first held fire creates the chat; the second goes into it.
    expect(types()).toEqual(['chat.spawn_request', 'chat.input']);
    disp.close();
  });

  it('another host reporting does not release a fire held for this one', async () => {
    const state = { reported: false, exists: false };
    const { link, disp, types } = setup(state);
    await disp.dispatch(job, {}, 'cron');
    await link.emit({ type: 'folders.list', hostId: 'd2', roots: [], recent: [] });
    await tick();
    expect(types()).toEqual([]);
    disp.close();
  });

  it('a host that has reported is decided at once, as before', async () => {
    const { disp, types } = setup({ reported: true, exists: false });
    expect((await disp.dispatch(job, {}, 'cron')).status).toBe('sent');
    await disp.dispatch(job, {}, 'cron');
    expect(types()).toEqual(['chat.spawn_request', 'chat.input']);
    disp.close();
  });

  it('a held fire survives a server restart and is still decided by the report', async () => {
    const state = { reported: false, exists: false };
    const first = setup(state);
    first.disp.dispatch(job, {}, 'cron');
    // Let the first process's own startup flush run (and find nothing it may
    // release) before it is gone.
    await tick();
    first.disp.close();
    expect(first.types()).toEqual([]);

    // A new process: fresh in-memory state, same pending buffer on disk.
    const second = setup(state);
    state.reported = true;
    state.exists = true;
    await second.link.emit({ type: 'folders.list', hostId: 'd1', roots: [], recent: [] });
    await tick();
    expect(second.types()).toEqual(['chat.input']);
    second.disp.close();
  });
});
