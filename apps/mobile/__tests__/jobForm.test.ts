import { describe, it, expect } from 'vitest';
import { draftFromJob } from '@patch/client';
import {
  dayLabel,
  inMoreOptions,
  monthGrid,
  moreSummary,
  orderedProblems,
  stepMonth,
} from '../src/lib/jobForm';
import { CORPUS } from '../../../packages/client/test/jobs/corpus';

describe('which problems live under More options', () => {
  it('names the fields inside it, and not the ones outside', () => {
    expect(inMoreOptions('days')).toBe(true);
    expect(inMoreOptions('queueKey')).toBe(true);
    expect(inMoreOptions('dates')).toBe(true);
    expect(inMoreOptions('schedule')).toBe(false);
    expect(inMoreOptions('instructions')).toBe(false);
  });

  it('puts problems in the order they run down the page', () => {
    expect(
      orderedProblems({ group: 'x', instructions: 'b', name: 'a', gate: 'c' }).map(([k]) => k),
    ).toEqual(['name', 'gate', 'instructions', 'group']);
  });
});

describe('the closed More options heading', () => {
  it('is empty when nothing is set', () => {
    expect(moreSummary(draftFromJob(CORPUS.plainCron!))).toBe('');
  });

  it('lists what is set', () => {
    expect(moreSummary(draftFromJob(CORPUS.windowAllDaySomeDays!))).toBe('Days');
    expect(moreSummary(draftFromJob(CORPUS.appendChat!))).toContain('Same chat');
    expect(moreSummary(draftFromJob(CORPUS.dated!))).toBe('Dates');
  });
});

describe('days and months', () => {
  it('writes a day as the design does', () => {
    expect(dayLabel('2026-12-29')).toBe('Tue 29 December 2026');
    expect(dayLabel('')).toBe('');
  });

  it('lays a month out Monday first', () => {
    const weeks = monthGrid(2026, 12);
    // 1 December 2026 is a Tuesday.
    expect(weeks[0]).toEqual([null, 1, 2, 3, 4, 5, 6]);
    expect(
      weeks
        .at(-1)
        ?.filter((d) => d !== null)
        .at(-1),
    ).toBe(31);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });

  it('steps across a year end both ways', () => {
    expect(stepMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(stepMonth(2027, 1, -1)).toEqual({ year: 2026, month: 12 });
  });
});
