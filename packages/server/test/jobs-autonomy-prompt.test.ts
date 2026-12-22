// Autonomy prompt (spec/08 § Autonomy prompt): text prepended to a job's
// first user-turn. Default unless customised — there is no "off" state — so
// what has to round-trip is the store (create/patch/clear-via-null/reload),
// the REST surface, and the DISPATCHER actually prefacing the rendered
// prompt with it.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobStore } from '../src/jobs/store.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '../src/jobs/types.js';
import type { Job } from '../src/jobs/types.js';

const silentLogger = pino({ level: 'silent' });

const TRIGGER = { type: 'cron', expression: '0 7 * * *' } as const;
const ACTION = { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' } as const;

describe('job autonomy prompt', () => {
  let dir: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-autonomy-'));
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
  });

  // ---- store ---------------------------------------------------------

  describe('JobStore', () => {
    function makeStore(): JobStore {
      return new JobStore({ dataDir: dir, logger: silentLogger, watch: false });
    }

    it('a new job carries no override unless one is given at creation', async () => {
      const store = makeStore();
      try {
        const job = store.create({ name: 'j', trigger: TRIGGER, action: ACTION });
        expect(job.autonomyPrompt).toBeUndefined();

        const custom = store.create({
          name: 'j2',
          trigger: TRIGGER,
          action: ACTION,
          autonomyPrompt: 'Be quick.',
        });
        expect(custom.autonomyPrompt).toBe('Be quick.');
      } finally {
        await store.close();
      }
    });

    it('patch sets, changes, and clears (via null) the override', async () => {
      const store = makeStore();
      try {
        const job = store.create({ name: 'j', trigger: TRIGGER, action: ACTION });
        expect(store.patch(job.id, { autonomyPrompt: 'First.' }).autonomyPrompt).toBe('First.');
        expect(store.get(job.id)?.autonomyPrompt).toBe('First.');
        expect(store.patch(job.id, { autonomyPrompt: 'Second.' }).autonomyPrompt).toBe('Second.');
        // `null` is the explicit "back to default" instruction — omitting the
        // key would leave the override alone instead.
        expect(store.patch(job.id, { autonomyPrompt: null }).autonomyPrompt).toBeUndefined();
      } finally {
        await store.close();
      }
    });

    it('a customised job survives a reload from disk', async () => {
      const first = makeStore();
      let id: string;
      try {
        id = first.create({
          name: 'j',
          trigger: TRIGGER,
          action: ACTION,
          autonomyPrompt: 'Be quick.',
        }).id;
      } finally {
        await first.close();
      }
      const second = makeStore();
      try {
        expect(second.get(id)?.autonomyPrompt).toBe('Be quick.');
      } finally {
        await second.close();
      }
    });

    it('patching an unrelated field leaves an existing override alone', async () => {
      const store = makeStore();
      try {
        const job = store.create({
          name: 'j',
          trigger: TRIGGER,
          action: ACTION,
          autonomyPrompt: 'Be quick.',
        });
        const patched = store.patch(job.id, { enabled: false });
        expect(patched.autonomyPrompt).toBe('Be quick.');
      } finally {
        await store.close();
      }
    });
  });

  // ---- REST ------------------------------------------------------------

  describe('REST /api/jobs', () => {
    async function bootstrap(): Promise<{
      built: Awaited<ReturnType<typeof buildAll>>;
      auth: { authorization: string };
    }> {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      registry.upsertSurface({
        surfaceId: 'srf-autonomy',
        surfaceKind: 'terminal',
        label: 'cli',
        issuedAt: 1,
      });
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-autonomy',
        surfaceKind: 'terminal',
        label: 'cli',
      });
      const built = await buildAll({
        logger: false,
        registry,
        hostLink: new InProcessHostLink(),
      });
      return { built, auth: { authorization: `Bearer ${jwt}` } };
    }

    it('POST creates a job carrying its custom prompt', async () => {
      const { built, auth } = await bootstrap();
      try {
        const res = await built.app.inject({
          method: 'POST',
          url: '/api/jobs',
          headers: auth,
          payload: { name: 'j', trigger: TRIGGER, action: ACTION, autonomyPrompt: 'Be quick.' },
        });
        expect(res.statusCode).toBe(201);
        expect((res.json() as Job).autonomyPrompt).toBe('Be quick.');
      } finally {
        await built.app.close();
      }
    });

    it('PATCH sets, and null clears, the override', async () => {
      const { built, auth } = await bootstrap();
      try {
        const created = (
          await built.app.inject({
            method: 'POST',
            url: '/api/jobs',
            headers: auth,
            payload: { name: 'j', trigger: TRIGGER, action: ACTION },
          })
        ).json() as Job;
        expect(created.autonomyPrompt).toBeUndefined();

        const patched = await built.app.inject({
          method: 'PATCH',
          url: `/api/jobs/${created.id}`,
          headers: auth,
          payload: { autonomyPrompt: 'Be quick.' },
        });
        expect(patched.statusCode).toBe(200);
        expect((patched.json() as Job).autonomyPrompt).toBe('Be quick.');

        const cleared = await built.app.inject({
          method: 'PATCH',
          url: `/api/jobs/${created.id}`,
          headers: auth,
          payload: { autonomyPrompt: null },
        });
        expect((cleared.json() as Job).autonomyPrompt).toBeUndefined();
      } finally {
        await built.app.close();
      }
    });

    it('rejects an empty string with 400', async () => {
      const { built, auth } = await bootstrap();
      try {
        const res = await built.app.inject({
          method: 'POST',
          url: '/api/jobs',
          headers: auth,
          payload: { name: 'j', trigger: TRIGGER, action: ACTION, autonomyPrompt: '' },
        });
        expect(res.statusCode).toBe(400);
      } finally {
        await built.app.close();
      }
    });
  });

  // ---- dispatcher --------------------------------------------------------

  describe('JobDispatcher', () => {
    function makeJob(overrides: Partial<Job> = {}): Job {
      return {
        id: 'j_000000000000000000AVT0N0MY',
        name: 'test',
        enabled: true,
        trigger: TRIGGER,
        filter: null,
        action: ACTION,
        createdAt: 1,
        updatedAt: 1,
        ...overrides,
      };
    }

    /** The autonomy prompt each spawn was sent with, as the host frames it in front of the job's words. */
    async function fire(
      jobs: Job[],
      accountPrompt: () => string,
    ): Promise<Array<string | undefined>> {
      const link = new InProcessHostLink();
      let n = 0;
      const disp = new JobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => `fire-${n++}`,
        autonomyPrompt: accountPrompt,
      });
      try {
        for (const job of jobs) await disp.dispatch(job, { firedAt: '1' }, 'cron');
        return link.sent.flatMap((s) =>
          s.event.type === 'chat.spawn_request' && s.event.source?.kind === 'job'
            ? [s.event.source.autonomy]
            : [],
        );
      } finally {
        disp.close();
      }
    }

    it("is sent as the source's autonomy, not written into the job's words", async () => {
      const link = new InProcessHostLink();
      const disp = new JobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link,
        logger: silentLogger,
        idGenerator: () => 'fixed-autonomy',
        autonomyPrompt: () => DEFAULT_JOB_AUTONOMY_PROMPT,
      });
      try {
        await disp.dispatch(makeJob(), { firedAt: '1' }, 'cron');
        const sent = link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
        expect(sent).toMatchObject({
          prompt: 'go',
          source: { autonomy: DEFAULT_JOB_AUTONOMY_PROMPT },
        });
      } finally {
        disp.close();
      }
    });

    it("is the ACCOUNT prompt for an uncustomised job, and the job's own override when it has one", async () => {
      expect(
        await fire([makeJob(), makeJob({ autonomyPrompt: 'Mine.' })], () => 'House rule.'),
      ).toEqual(['House rule.', 'Mine.']);
    });

    it('an edit to the account prompt reaches the NEXT fire of an uncustomised job', async () => {
      let account = 'First rule.';
      const job = makeJob();
      const first = await fire([job], () => account);
      account = 'Second rule.';
      expect([...first, ...(await fire([job], () => account))]).toEqual([
        'First rule.',
        'Second rule.',
      ]);
    });
  });
});
