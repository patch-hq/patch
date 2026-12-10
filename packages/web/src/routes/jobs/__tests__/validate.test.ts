import { describe, expect, it } from 'vitest';
import { draftFromJob, newDraft } from '../model/draft.js';
import { validateDraft } from '../model/validate.js';
import { follows, makeJob } from './fixtures.js';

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
      { ...good, trigger: { type: 'webhook', scheme: 'bearer', secret: '' } },
      [],
    );
    expect(p.webhook).toBeDefined();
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
