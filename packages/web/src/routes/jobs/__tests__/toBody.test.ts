import { describe, expect, it } from 'vitest';
import { JobCreateBody, JobPatchBody } from '@patch/wire/jobs';
import { draftFromJob, newDraft } from '../model/draft.js';
import { filterOf, toBody } from '../model/toBody.js';
import { makeJob } from './fixtures.js';

describe('toBody for an existing job', () => {
  const job = makeJob({
    id: 'a',
    autonomyPrompt: 'custom',
    oneOff: true,
    wakeHost: true,
    expiresAt: 99,
    filter: 'now >= "2026-01-01T00:00:00.000Z" and payload.foo = "bar"',
  });

  it('sends nothing for an untouched draft, so unshown fields survive', () => {
    const out = toBody(draftFromJob(job));
    expect(out).toEqual({ kind: 'patch', id: 'a', body: {} });
  });

  it('sends only what changed', () => {
    const d = { ...draftFromJob(job), name: 'Renamed', concurrency: 2 };
    expect(toBody(d)).toEqual({
      kind: 'patch',
      id: 'a',
      body: { name: 'Renamed', concurrency: 2 },
    });
  });

  it('keeps the stored filter text byte for byte while the date part is unchanged', () => {
    expect(filterOf(draftFromJob(job))).toBe(job.filter);
  });

  it('folds an edited date back into the filter with the remainder kept', () => {
    const d = draftFromJob(job);
    const out = toBody({ ...d, dates: { start: d.dates.start, stop: '2026-02-01T00:00:00.000Z' } });
    expect(out.kind === 'patch' && out.body.filter).toContain('payload.foo = "bar"');
    expect(out.kind === 'patch' && out.body.filter).toContain('2026-02-01');
  });

  it('clears a removed optional with null, and a group with an empty string', () => {
    const base = makeJob({ id: 'a', group: 'Home', concurrency: 1, timeoutMinutes: 5 });
    const d = { ...draftFromJob(base), group: '', concurrency: null, timeoutMinutes: null };
    const out = toBody(d);
    expect(out).toEqual({
      kind: 'patch',
      id: 'a',
      body: { group: '', concurrency: null, timeoutMinutes: null },
    });
    expect(JobPatchBody.safeParse(out.body).success).toBe(true);
  });
});

describe('toBody for a new job', () => {
  it('builds a create body that the wire accepts and omits empty optionals', () => {
    const d = newDraft({ name: 'N', action: makeJob({ id: 'x' }).action, group: 'G' });
    const out = toBody(d);
    expect(out.kind).toBe('create');
    expect(out.body).toEqual({
      name: 'N',
      enabled: true,
      trigger: d.trigger,
      action: d.action,
      group: 'G',
    });
    expect(JobCreateBody.safeParse(out.body).success).toBe(true);
  });

  it('carries the hidden fields of a duplicate', () => {
    const d = newDraft({ name: 'N', action: makeJob({ id: 'x' }).action, carry: { oneOff: true } });
    expect(toBody(d).body).toMatchObject({ oneOff: true });
  });
});
