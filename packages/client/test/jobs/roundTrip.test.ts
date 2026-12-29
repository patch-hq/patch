import { describe, expect, it } from 'vitest';
import {
  choiceOf,
  draftFromJob,
  isDirty,
  runningMode,
  scheduleSummary,
  setKind,
  setRun,
  setRunsWhen,
  setStartsFrom,
  shapeOf,
  toBody,
  validateDraft,
  activeTime,
  onceTime,
  type FormContext,
} from '../../src/index.js';
import { makeJob } from '../../src/testing/jobFixtures.js';
import { CORPUS, NOW, ZONE } from './corpus.js';

const ctx: FormContext = { zone: ZONE, now: NOW };
const jobs = [makeJob({ id: 'plain' }), ...Object.values(CORPUS)];

describe('open a stored job, change nothing, save', () => {
  it.each(Object.entries(CORPUS))('%s saves an empty patch', (_name, job) => {
    const draft = draftFromJob(job);
    const out = toBody(draft);
    expect(out.kind).toBe('patch');
    expect(out.body).toEqual({});
    expect(out.address).toBeUndefined();
    expect(isDirty(draft)).toBe(false);
  });

  it.each(Object.entries(CORPUS))('%s opens: every reading of it works', (_name, job) => {
    const draft = draftFromJob(job);
    expect(() => choiceOf(draft)).not.toThrow();
    expect(() => scheduleSummary(draft, ctx)).not.toThrow();
    expect(() => activeTime(draft, ZONE)).not.toThrow();
    expect(() => onceTime(draft, ctx)).not.toThrow();
    expect(() => runningMode(draft)).not.toThrow();
  });

  it.each(Object.entries(CORPUS))('%s has no problem of its own making', (_name, job) => {
    // The impossible 31 April is the one stored job the form cannot show as a date.
    const problems = validateDraft(draftFromJob(job), jobs, ctx);
    expect(problems).toEqual({});
  });

  it.each(Object.entries(CORPUS))(
    '%s: choosing the choice it is already on changes nothing',
    (_name, job) => {
      const d = draftFromJob(job);
      const c = choiceOf(d);
      expect(setKind(d, c.kind, ctx)).toBe(d);
      if (c.startsFrom === 'schedule' || c.startsFrom === 'webhook') {
        expect(setStartsFrom(d, c.startsFrom, ctx)).toBe(d);
      }
      if (c.runsWhen === 'time' || c.runsWhen === 'check' || c.runsWhen === 'webhook') {
        expect(setRunsWhen(d, c.runsWhen, ctx)).toBe(d);
      }
      if (c.run) expect(setRun(d, c.run, ctx)).toBe(d);
    },
  );

  it.each(Object.entries(CORPUS))(
    '%s: going to another choice and back saves an empty patch again',
    (_name, job) => {
      const d = draftFromJob(job);
      const c = choiceOf(d);
      const other = c.kind === 'repeats' ? 'oneOff' : 'repeats';
      const there = setKind(d, other, ctx);
      expect(shapeOf(there)).not.toBe(shapeOf(d));
      const back = setKind(there, c.kind, ctx);
      expect(shapeOf(back)).toBe(shapeOf(d));
      expect(toBody(back).body).toEqual({});
    },
  );
});

describe('how the odd ones read', () => {
  it('a one-off stored as a cron with a date is a one-off time', () => {
    const d = draftFromJob(CORPUS.oneOffAsCron!);
    expect(choiceOf(d)).toMatchObject({ kind: 'oneOff', runsWhen: 'time' });
    // 28 December 2026: the next 24 September is in 2027.
    expect(onceTime(d, ctx)).toEqual({ date: '2027-09-24', time: '08:00' });
  });
  it('a one-off on 29 February reads as the next leap day', () => {
    expect(onceTime(draftFromJob(CORPUS.oneOffLeapDay!), ctx)).toEqual({
      date: '2028-02-29',
      time: '02:30',
    });
  });
  it('a one-off with an odd cron opens as "other" and shows its schedule', () => {
    expect(choiceOf(draftFromJob(CORPUS.oneOffOddCron!)).runsWhen).toBe('other');
    expect(choiceOf(draftFromJob(CORPUS.oneOffRecurrence!)).runsWhen).toBe('other');
    expect(choiceOf(draftFromJob(CORPUS.oneOffFollows!)).runsWhen).toBe('other');
    expect(choiceOf(draftFromJob(CORPUS.oneOffImpossibleDay!)).runsWhen).toBe('other');
  });
  it('a one-off with a check is a check, even with a cron that is not "every N minutes"', () => {
    expect(choiceOf(draftFromJob(CORPUS.oneOffCheck!)).runsWhen).toBe('check');
    expect(choiceOf(draftFromJob(CORPUS.oneOffCheckOdd!)).runsWhen).toBe('check');
  });
  it('a one-off webhook with a hidden check keeps it', () => {
    const d = draftFromJob(CORPUS.oneOffWebhookWithGate!);
    expect(choiceOf(d).runsWhen).toBe('webhook');
    expect(d.gate?.command).toBe('test -s new.txt');
  });
  it('a bare concurrency reads as queue and a parallel one as start another', () => {
    expect(runningMode(draftFromJob(CORPUS.bareConcurrency!))).toBe('queue');
    expect(runningMode(draftFromJob(CORPUS.parallel!))).toBe('parallel');
    expect(runningMode(draftFromJob(CORPUS.appendChat!))).toBe('append');
  });
});
