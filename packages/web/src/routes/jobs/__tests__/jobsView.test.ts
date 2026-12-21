import { describe, expect, it } from 'vitest';
import { NO_JOB_FILTER } from '../../../lib/jobFilter.js';
import { buildView, indents, sequencesOf, whatRuns, type ListJob } from '../list/jobsView.js';
import { follows, makeJob } from '@patch/client/testing';

const view = (
  jobs: ListJob[],
  query = '',
  filter = NO_JOB_FILTER,
  senders: ReadonlyMap<string, string> = new Map(),
  sort: Parameters<typeof buildView>[4] = 'name',
) => buildView(jobs, sequencesOf(jobs), query, filter, sort, senders);

describe('whatRuns', () => {
  it('names the skill, else Script or Prompt', () => {
    expect(
      whatRuns(
        makeJob({ id: 'a', action: { type: 'spawn', hostId: 'h', folder: '/', skill: 'tidy' } }),
      ),
    ).toBe('tidy');
    expect(
      whatRuns(
        makeJob({ id: 'b', action: { type: 'script', hostId: 'h', folder: '/', command: 'ls' } }),
      ),
    ).toBe('Script');
    expect(whatRuns(makeJob({ id: 'c' }))).toBe('Prompt');
  });
});

describe('buildView', () => {
  it('groups by the job group, ungrouped last', () => {
    const v = view([makeJob({ id: 'a' }), makeJob({ id: 'b', group: 'Life' })]);
    expect(v.groups.map((g) => g.group)).toEqual(['Life', null]);
  });

  it('keeps sequence members out of the groups and shows the chain once', () => {
    const v = view([
      makeJob({ id: 'h' }),
      follows('s1', 'h'),
      follows('s2', 's1'),
      makeJob({ id: 'x' }),
    ]);
    expect(v.groups.flatMap((g) => g.jobs.map((j) => j.id))).toEqual(['x']);
    expect(v.sequences).toHaveLength(1);
    expect(v.sequences[0]?.steps.map((s) => s.job.id)).toEqual(['s1', 's2']);
  });

  it('lists a follower with no head as broken, with the reason', () => {
    const v = view([follows('s', 'gone')]);
    expect(v.broken).toEqual([
      { job: expect.objectContaining({ id: 's' }), reason: 'missing-target' },
    ]);
  });

  it('a filter narrows which sequences show but never cuts a chain', () => {
    const jobs = [makeJob({ id: 'h' }), follows('s1', 'h', { enabled: false })];
    const v = view(jobs, '', { ...NO_JOB_FILTER, status: 'disabled' });
    expect(v.sequences).toHaveLength(1);
    expect(v.sequences[0]?.steps).toHaveLength(1);
    expect(view(jobs, '', { ...NO_JOB_FILTER, status: 'enabled' }).sequences).toHaveLength(1);
  });

  it('searches the name, group, schedule and skill the row shows', () => {
    const jobs = [
      makeJob({ id: 'a', name: 'Culture week' }),
      makeJob({ id: 'b', name: 'Other', group: 'Pipelines' }),
      makeJob({
        id: 'c',
        name: 'Third',
        trigger: { type: 'webhook', address: 'todoist' } as ListJob['trigger'],
      }),
    ];
    const names = (q: string, senders: ReadonlyMap<string, string> = new Map()) =>
      view(jobs, q, NO_JOB_FILTER, senders).groups.flatMap((g) => g.jobs.map((j) => j.id));
    expect(names('culture')).toEqual(['a']);
    expect(names('pipelines')).toEqual(['b']);
    expect(names('todoist')).toEqual([]);
    expect(names('todoist', new Map([['todoist', 'Todoist']]))).toEqual(['c']);
    expect(names('mon 07:00')).toEqual(['b', 'a']);
  });

  it('puts archived and finished jobs aside, archived first', () => {
    const v = view([
      makeJob({ id: 'a', archived: true, expiredAt: 5 }),
      makeJob({ id: 'b', expiredAt: 5 }),
      makeJob({ id: 'c' }),
    ]);
    expect(v.archived.map((j) => j.id)).toEqual(['a']);
    expect(v.finished.map((j) => j.id)).toEqual(['b']);
    expect(v.groups.flatMap((g) => g.jobs.map((j) => j.id))).toEqual(['c']);
  });
});

describe('indents', () => {
  const steps = (jobs: ListJob[]) => sequencesOf(jobs).sequences[0]!.steps;

  it('keeps a straight chain flush', () => {
    const jobs = [makeJob({ id: 'h' }), follows('a', 'h'), follows('b', 'a')];
    expect([...indents(steps(jobs))]).toEqual([
      ['a', 0],
      ['b', 0],
    ]);
  });

  it('indents each branch one level, and what follows it', () => {
    const jobs = [
      makeJob({ id: 'h' }),
      follows('a', 'h', { createdAt: 2 }),
      follows('b', 'h', { createdAt: 3 }),
      follows('c', 'b', { createdAt: 4 }),
    ];
    expect(Object.fromEntries(indents(steps(jobs)))).toEqual({ a: 1, b: 1, c: 1 });
  });
});
