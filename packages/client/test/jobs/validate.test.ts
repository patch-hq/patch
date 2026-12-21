import { describe, expect, it } from 'vitest';
import type { JobAction } from '@patch/wire/jobs';
import { draftFromJob, newDraft } from '../../src/jobs/draft.js';
import { validateDraft } from '../../src/jobs/validate.js';
import { follows, makeJob } from '../../src/testing/jobFixtures.js';

const action = makeJob({ id: 'x' }).action;
const good = newDraft({ name: 'N', action });

describe('validateDraft', () => {
  it('passes a good draft', () => {
    expect(validateDraft(good, [])).toEqual({});
  });

  it('places wire issues on their fields', () => {
    const p = validateDraft(
      {
        ...good,
        name: '',
        trigger: { type: 'cron', expression: '' },
        action: { type: 'spawn', hostId: '', folder: '/w', prompt: 'x' },
      },
      [],
    );
    expect(p.name).toBe('Required');
    expect(p.schedule).toBeDefined();
    expect(p.folder).toBeDefined();
    expect(p.form).toBeUndefined();
  });

  it('puts a missing skill and prompt on instructions', () => {
    const p = validateDraft({ ...good, action: { type: 'spawn', hostId: 'h', folder: '/w' } }, []);
    expect(p.instructions).toBeDefined();
  });

  it('puts a webhook problem on the webhook field', () => {
    const p = validateDraft(
      {
        ...good,
        trigger: { type: 'webhook', address: '' },
        address: {
          name: 'Mine',
          check: { type: 'token', from: { in: 'header', name: 'x' } },
          from: null,
        },
      },
      [],
    );
    expect(p.webhook).toBeDefined();
    expect(p.address).toBeUndefined();
  });

  it('asks a new address for a name', () => {
    const blank = { name: ' ', check: { type: 'none' as const }, from: null };
    const p = validateDraft(
      { ...good, trigger: { type: 'webhook', address: '' }, address: blank },
      [],
    );
    expect(p.address).toBeDefined();
    const named = validateDraft(
      {
        ...good,
        trigger: { type: 'webhook', address: '' },
        address: { ...blank, name: 'Billing' },
      },
      [],
    );
    expect(named.address).toBeUndefined();
    // A job that names an existing address has nothing more to say about it.
    expect(
      validateDraft({ ...good, trigger: { type: 'webhook', address: 'todoist' } }, []).address,
    ).toBeUndefined();
  });

  it('validates a patch against the patch schema', () => {
    const d = { ...draftFromJob(makeJob({ id: 'a' })), name: '' };
    expect(validateDraft(d, []).name).toBe('Required');
  });

  it('checks the date range, and queueing against concurrency', () => {
    const d = {
      ...good,
      dates: { start: '2026-03-01T00:00:00.000Z', stop: '2026-01-01T00:00:00.000Z' },
      concurrency: 2,
      queueing: { mode: 'queue' as const },
    };
    const p = validateDraft(d, []);
    expect(p.dates).toBeDefined();
    expect(p.queueing).toBeDefined();
  });

  it('refuses wake host on anything but a cron schedule', () => {
    const hook = { type: 'webhook' as const, address: 'a' };
    expect(validateDraft({ ...good, wakeHost: true, trigger: hook }, []).wakeHost).toBeDefined();
    expect(validateDraft({ ...good, wakeHost: true }, []).wakeHost).toBeUndefined();
    expect(validateDraft({ ...good, trigger: hook }, []).wakeHost).toBeUndefined();
  });

  it('refuses queueing limits the wire rejects', () => {
    const queue = { mode: 'queue' as const, concurrency: 0 };
    expect(validateDraft({ ...good, queueing: queue }, []).queueing).toBeDefined();
    const append = { mode: 'append' as const, idleTimeoutMs: 0 };
    const continues = { ...good, action: { ...good.action, type: 'continue' } as JobAction };
    expect(validateDraft({ ...continues, queueing: append }, []).queueing).toBeDefined();
    expect(validateDraft({ ...good, queueing: { mode: 'queue', concurrency: 2 } }, [])).toEqual({});
  });

  it('refuses a cron schedule whose text does not parse', () => {
    expect(validateDraft({ ...good, schedule: { text: 'whenever' } }, []).schedule).toBeDefined();
    expect(
      validateDraft({ ...good, schedule: { text: 'every day at 9am' } }, []).schedule,
    ).toBeUndefined();
    const rule = { type: 'recurrence' as const, rrule: 'FREQ=WEEKLY;BYDAY=MO', timezone: 'UTC' };
    expect(
      validateDraft({ ...good, trigger: rule, schedule: { text: 'whenever' } }, []).schedule,
    ).toBeDefined();
  });

  it('refuses append without a continue action', () => {
    expect(validateDraft({ ...good, queueing: { mode: 'append' } }, []).queueing).toBeDefined();
  });

  describe('follows', () => {
    const a = makeJob({ id: 'a' });
    const b = follows('b', 'a');
    it('needs the target to exist', () => {
      expect(
        validateDraft({ ...good, trigger: { type: 'follows', jobId: 'nope' } }, [a]).follows,
      ).toBe('Job not found');
    });
    it('accepts an existing target', () => {
      expect(validateDraft({ ...good, trigger: { type: 'follows', jobId: 'a' } }, [a, b])).toEqual(
        {},
      );
    });
    it('refuses a cycle through other jobs, and following itself', () => {
      const d = { ...draftFromJob(a), trigger: { type: 'follows' as const, jobId: 'b' } };
      expect(validateDraft(d, [a, b]).follows).toBeDefined();
      const self = { ...draftFromJob(a), trigger: { type: 'follows' as const, jobId: 'a' } };
      expect(validateDraft(self, [a]).follows).toBeDefined();
    });
    it('is not fooled by an existing cycle elsewhere', () => {
      const c = follows('c', 'd');
      const d = follows('d', 'c');
      expect(validateDraft({ ...good, trigger: { type: 'follows', jobId: 'c' } }, [c, d])).toEqual(
        {},
      );
    });
  });
});
