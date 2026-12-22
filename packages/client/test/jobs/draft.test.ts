import { describe, expect, it } from 'vitest';
import {
  deepEqual,
  draftFromJob,
  duplicateDraft,
  followsDraft,
  isDirty,
  newDraft,
} from '../../src/jobs/draft.js';
import { makeJob } from '../../src/testing/jobFixtures.js';

describe('draftFromJob', () => {
  it('lifts the date range out of the filter and leaves the JSONata remainder', () => {
    const job = makeJob({
      id: 'a',
      filter: 'now >= "2026-01-01T00:00:00.000Z" and payload.foo = "bar"',
    });
    const d = draftFromJob(job);
    expect(d.dates.start).toBe('2026-01-01T00:00:00.000Z');
    expect(d.dates.stop).toBeNull();
    expect(d.filter).toBe('payload.foo = "bar"');
    expect(d.base).toBe(job);
  });

  it('maps absent optionals to null / empty', () => {
    const d = draftFromJob(makeJob({ id: 'a' }));
    expect(d).toMatchObject({
      group: '',
      gate: null,
      window: null,
      concurrency: null,
      queueing: null,
    });
    expect(d.filter).toBe('');
  });
});

describe('isDirty', () => {
  const job = makeJob({ id: 'a', group: 'Home' });
  it('is clean straight after loading', () => {
    expect(isDirty(draftFromJob(job))).toBe(false);
  });
  it('ignores the schedule text, which is only a view of the trigger', () => {
    const d = draftFromJob(job);
    expect(isDirty({ ...d, schedule: { text: 'every monday' } })).toBe(false);
  });
  it('counts schedule text no trigger came from as an edit', () => {
    const d = draftFromJob(job);
    expect(isDirty({ ...d, schedule: { text: 'whenever' } })).toBe(true);
  });
  it('sees an edit and sees it undone', () => {
    const d = draftFromJob(job);
    expect(isDirty({ ...d, name: 'b' })).toBe(true);
    expect(isDirty({ ...d, name: 'a' })).toBe(false);
  });
  it('compares a new job against the draft it started as', () => {
    const fresh = newDraft({ action: makeJob({ id: 'x' }).action });
    expect(isDirty(fresh, fresh)).toBe(false);
    expect(isDirty({ ...fresh, name: 'x' }, fresh)).toBe(true);
    expect(() => isDirty(fresh)).toThrow();
  });
});

describe('duplicateDraft', () => {
  it('is a new job that keeps the fields the editor never shows', () => {
    const d = duplicateDraft(
      makeJob({ id: 'a', name: 'Nightly', autonomyPrompt: 'be bold', wakeHost: true }),
    );
    expect(d.base).toBeNull();
    expect(d.name).toBe('Nightly copy');
    expect(d.carry).toEqual({ autonomyPrompt: 'be bold' });
    expect(d.wakeHost).toBe(true);
  });
});

describe('deepEqual', () => {
  it('compares structure, not identity or key order', () => {
    expect(deepEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(deepEqual([1], { 0: 1 })).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
  });
});

describe('followsDraft', () => {
  it("is a new job that follows the parent, in the parent's place and group", () => {
    const parent = makeJob({ id: 'p', group: 'Ops' });
    const d = followsDraft(parent, 'any');
    expect(d.base).toBeNull();
    expect(d.trigger).toEqual({ type: 'follows', jobId: 'p', on: 'any' });
    expect(d.group).toBe('Ops');
    expect(d.action).toEqual({ type: 'spawn', hostId: 'h1', folder: '/work', prompt: '' });
  });

  it('leaves the place empty when the parent has none to give', () => {
    const parent = makeJob({ id: 'p', action: { type: 'message', chatId: 'c1', prompt: 'x' } });
    expect(followsDraft(parent).action).toMatchObject({ hostId: '', folder: '' });
  });
});
