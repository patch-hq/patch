import { describe, it, expect } from 'vitest';
import {
  AUTO_JOB_USAGE_IDS,
  DEFAULT_AUTO_JOBS,
  DEFAULT_SHARED_SETTINGS,
  SharedSettings,
  autoJobUsageLines,
  sumAutoJobUsage,
  type AutoJobUsageRow,
} from '../src/index.js';

const row = (over: Partial<AutoJobUsageRow>): AutoJobUsageRow => ({
  job: 'title',
  billing: 'subscription',
  monthRuns: 0,
  allRuns: 0,
  monthFailed: 0,
  allFailed: 0,
  monthTokens: 0,
  allTokens: 0,
  monthUsd: null,
  allUsd: null,
  ...over,
});

describe('automatic AI job defaults', () => {
  it('only the title and the tool-run labels start on', () => {
    expect(DEFAULT_AUTO_JOBS).toEqual({ title: true, toolRunLabels: true, sendBackSummary: false });
    expect(DEFAULT_SHARED_SETTINGS.autoJobs).toEqual(DEFAULT_AUTO_JOBS);
    expect(SharedSettings.shape.autoJobs.safeParse(DEFAULT_AUTO_JOBS).success).toBe(true);
  });
  it('refuses a job it does not know', () => {
    expect(
      SharedSettings.shape.autoJobs.safeParse({ ...DEFAULT_AUTO_JOBS, status: true }).success,
    ).toBe(false);
  });
});

describe('autoJobUsageLines', () => {
  it('has a line for every job, saying not run when it has not', () => {
    const lines = autoJobUsageLines([]);
    expect(lines.map((l) => l.job)).toEqual([...AUTO_JOB_USAGE_IDS]);
    expect(lines.every((l) => l.month === 'not run' && l.all === 'not run')).toBe(true);
  });

  it('sums hosts; a subscription shows tokens and no dollars, an API key dollars', () => {
    const hostA = [row({ monthRuns: 2, allRuns: 2, monthTokens: 1000, allTokens: 1000 })];
    const hostB = [
      row({ monthRuns: 1, allRuns: 1, monthTokens: 500, allTokens: 500 }),
      row({
        job: 'goalCheck',
        billing: 'api',
        monthRuns: 4,
        allRuns: 4,
        monthFailed: 1,
        allFailed: 1,
        monthTokens: 2000,
        allTokens: 2000,
        monthUsd: 0.5,
        allUsd: 0.5,
      }),
    ];
    expect(sumAutoJobUsage([hostA, hostB]).find((r) => r.job === 'title')?.monthRuns).toBe(3);
    const lines = autoJobUsageLines([hostA, hostB]);
    expect(lines.find((l) => l.job === 'title')?.month).toBe(
      '3 runs · 1,500 tokens · subscription',
    );
    expect(lines.find((l) => l.job === 'goalCheck')?.month).toBe(
      '4 runs · 1 failed · 2,000 tokens · $0.500',
    );
  });

  it('counts paid speech in characters', () => {
    const lines = autoJobUsageLines([
      [
        row({
          job: 'paidSpeech',
          billing: 'api',
          monthRuns: 1,
          allRuns: 1,
          monthTokens: 120,
          allTokens: 120,
          monthUsd: 0.002,
          allUsd: 0.002,
        }),
      ],
    ]);
    expect(lines.find((l) => l.job === 'paidSpeech')?.month).toBe(
      '1 run · 120 characters · $0.002',
    );
  });
});
