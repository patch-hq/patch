// narrowJobs — structured narrowing on the Jobs list (spec/14 § Jobs view).
// A filter: criteria in, list out.

import { describe, it, expect } from 'vitest';
import {
  narrowJobs,
  jobModelOptions,
  UNSET_MODEL,
  JOB_STATUS_FILTERS,
  JOB_TRIGGER_FILTERS,
  NO_JOB_FILTER,
  type FilterableJob,
  type JobFilter,
} from '../src/job-filter.js';

function job(name: string, enabled: boolean, trigger: string): FilterableJob & { name: string } {
  return { name, enabled, trigger: { type: trigger } };
}

const ALL = [
  job('cron-on', true, 'cron'),
  job('cron-off', false, 'cron'),
  job('hook-on', true, 'webhook'),
  job('follows-off', false, 'follows'),
];

const names = (jobs: Array<{ name: string }>): string[] => jobs.map((j) => j.name);

function filter(partial: Partial<JobFilter>): JobFilter {
  return { ...NO_JOB_FILTER, ...partial };
}

describe('model filter', () => {
  const m = (name: string, action: FilterableJob['action']): FilterableJob & { name: string } => ({
    name,
    enabled: true,
    trigger: { type: 'cron' },
    action,
  });
  const MODELS = [
    m('opus', { type: 'spawn', model: 'claude-opus-5' }),
    m('sonnet', { type: 'ensure', model: 'claude-sonnet-5' }),
    m('unset', { type: 'spawn' }),
    m('cmd', { type: 'command' }),
    m('msg', { type: 'message' }),
  ];

  it('narrows to one model', () => {
    expect(names(narrowJobs(MODELS, filter({ model: 'claude-opus-5' })))).toEqual(['opus']);
  });
  it('narrows to jobs with no model set, excluding actions that carry none', () => {
    expect(names(narrowJobs(MODELS, filter({ model: UNSET_MODEL })))).toEqual(['unset']);
  });
  it('lists distinct pinned models and reports unset ones', () => {
    const opus = { value: 'claude-opus-5', label: 'Opus 5' };
    const sonnet = { value: 'claude-sonnet-5', label: 'Sonnet 5' };
    const unset = { value: UNSET_MODEL, label: 'No model set' };
    expect(jobModelOptions(MODELS, 'all')).toEqual([opus, sonnet, unset]);
    expect(jobModelOptions([MODELS[0]!], 'all')).toEqual([opus]);
  });
  it('keeps offering the current choice when no job carries it any more', () => {
    expect(jobModelOptions([], 'claude-opus-5')).toEqual([
      { value: 'claude-opus-5', label: 'Opus 5' },
    ]);
    expect(jobModelOptions([], UNSET_MODEL)).toEqual([
      { value: UNSET_MODEL, label: 'No model set' },
    ]);
  });
});

describe('narrowJobs', () => {
  it('narrows nothing when both axes are "all"', () => {
    expect(names(narrowJobs(ALL, NO_JOB_FILTER))).toEqual(names(ALL));
  });

  it('narrows to enabled jobs', () => {
    expect(names(narrowJobs(ALL, filter({ status: 'enabled' })))).toEqual(['cron-on', 'hook-on']);
  });

  it('narrows to disabled jobs', () => {
    expect(names(narrowJobs(ALL, filter({ status: 'disabled' })))).toEqual([
      'cron-off',
      'follows-off',
    ]);
  });

  it('narrows to each trigger type', () => {
    expect(names(narrowJobs(ALL, filter({ trigger: 'schedule' })))).toEqual([
      'cron-on',
      'cron-off',
    ]);
    expect(names(narrowJobs(ALL, filter({ trigger: 'webhook' })))).toEqual(['hook-on']);
    expect(names(narrowJobs(ALL, filter({ trigger: 'follows' })))).toEqual(['follows-off']);
  });

  it('composes the two axes by AND', () => {
    expect(
      names(narrowJobs(ALL, { status: 'disabled', trigger: 'schedule', model: 'all' })),
    ).toEqual(['cron-off']);
    expect(narrowJobs(ALL, { status: 'enabled', trigger: 'follows', model: 'all' })).toEqual([]);
  });

  it('composes with a search that has already been applied (AND over both)', () => {
    // The route searches first and filters the survivors; the composition is
    // the intersection either way round.
    const searched = ALL.filter((j) => j.name.includes('cron'));
    expect(names(narrowJobs(searched, filter({ status: 'enabled' })))).toEqual(['cron-on']);
    const filtered = narrowJobs(ALL, filter({ status: 'enabled' }));
    expect(names(filtered.filter((j) => j.name.includes('cron')))).toEqual(['cron-on']);
  });

  it('preserves the incoming order', () => {
    expect(names(narrowJobs(ALL, filter({ status: 'enabled' })))).toEqual(
      names(ALL.filter((j) => j.enabled)),
    );
  });

  it('does not mutate the list it was given', () => {
    const before = names(ALL);
    narrowJobs(ALL, filter({ status: 'enabled' }));
    expect(names(ALL)).toEqual(before);
  });
});

describe('filter options', () => {
  it('offers every status and every trigger type, each leading with its "any" row', () => {
    expect(JOB_STATUS_FILTERS.map((o) => o.value)).toEqual(['all', 'enabled', 'disabled']);
    expect(JOB_STATUS_FILTERS[0]?.label).toBe('All');
    expect(JOB_TRIGGER_FILTERS.map((o) => o.value)).toEqual([
      'all',
      'schedule',
      'follows',
      'webhook',
    ]);
    expect(JOB_TRIGGER_FILTERS[0]?.label).toBe('All');
  });
});
