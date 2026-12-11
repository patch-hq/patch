import { describe, it, expect } from 'vitest';
import { DEFAULT_AUTO_JOBS, DEFAULT_SHARED_SETTINGS, SharedSettings } from '../src/index.js';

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
