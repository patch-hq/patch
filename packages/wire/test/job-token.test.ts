import { describe, expect, it } from 'vitest';
import { activeToken, filterJobs, removeBangToken } from '../src/index.js';

describe('removeBangToken', () => {
  it('removes the token and one surrounding space', () => {
    const t = activeToken('run #job now', 8, '#')!;
    expect(removeBangToken('run #job now', t, 8)).toEqual({ text: 'run now', cursor: 4 });
  });
  it('leaves an empty draft when it was the whole message', () => {
    const t = activeToken('#job', 4, '#')!;
    expect(removeBangToken('#job', t, 4)).toEqual({ text: '', cursor: 0 });
  });
});

describe('filterJobs', () => {
  const jobs = [
    { id: 'a', name: 'Daily timesheet' },
    { id: 'b', name: 'Weekly timesheet' },
    { id: 'c', name: 'Backup' },
  ];
  it('ranks prefix, then substring, then letters in order', () => {
    expect(filterJobs(jobs, '').map((j) => j.id)).toEqual(['a', 'b', 'c']);
    expect(filterJobs(jobs, 'week').map((j) => j.id)).toEqual(['b']);
    expect(filterJobs(jobs, 'time').map((j) => j.id)).toEqual(['a', 'b']);
    expect(filterJobs(jobs, 'bkp').map((j) => j.id)).toEqual(['c']);
    expect(filterJobs(jobs, 'zzz')).toEqual([]);
  });
});
