import { describe, expect, it } from 'vitest';
import {
  activeTime,
  blankDraft,
  draftFromJob,
  endOfDay,
  nextCronFire,
  nextRun,
  scheduleSummary,
  setDays,
  setFirstDay,
  setHours,
  setHoursBetween,
  setLastDay,
  setScheduleText,
  setScheduleZone,
  startOfDay,
  toBody,
  toggleWeekday,
  weekdayWords,
  whenWords,
  validateDraft,
  withAction,
  type FormContext,
} from '../../src/index.js';
import { CORPUS, NOW, ZONE } from './corpus.js';

const ctx: FormContext = { zone: ZONE, now: NOW };
const fresh = () => withAction(blankDraft(ZONE, { hostId: 'h1', folder: '/p' }), { prompt: 'go' });

describe('active time', () => {
  it('a new job is every day, all day, with no limits', () => {
    const a = activeTime(fresh(), ZONE);
    expect(a).toMatchObject({ days: 'every', hours: 'all', firstDay: '', lastDay: '' });
  });
  it('some days, all day is a window from 00:00 to 23:59 with the days', () => {
    const d = setDays(fresh(), 'some', ZONE);
    expect(d.window).toEqual({
      start: '00:00',
      end: '23:59',
      timezone: ZONE,
      days: [1, 2, 3, 4, 5],
    });
    expect(activeTime(d, ZONE)).toMatchObject({ days: 'some', hours: 'all' });
  });
  it('ticks and unticks days, never down to none', () => {
    let d = setDays(fresh(), 'some', ZONE);
    d = toggleWeekday(toggleWeekday(d, 6, ZONE), 1, ZONE);
    expect(d.window?.days).toEqual([2, 3, 4, 5, 6]);
    let one = setDays(fresh(), 'some', ZONE);
    for (const day of [1, 2, 3, 4]) one = toggleWeekday(one, day, ZONE);
    expect(toggleWeekday(one, 5, ZONE)).toBe(one);
    expect(one.window?.days).toEqual([5]);
  });
  it('every day, all day is no window at all, and the days come back when asked for', () => {
    let d = toggleWeekday(setDays(fresh(), 'some', ZONE), 7, ZONE);
    d = setDays(d, 'every', ZONE);
    expect(d.window).toBeNull();
    expect(setDays(d, 'some', ZONE).window?.days).toEqual([1, 2, 3, 4, 5, 7]);
  });
  it('hours between, kept when it goes back to all day', () => {
    let d = setHoursBetween(fresh(), '09:00', '17:00', ZONE);
    expect(d.window).toEqual({ start: '09:00', end: '17:00', timezone: ZONE });
    d = setHours(d, 'all', ZONE);
    expect(d.window).toBeNull();
    d = setHours(d, 'between', ZONE);
    expect(d.window).toMatchObject({ start: '09:00', end: '17:00' });
  });
  it('an overnight window is allowed; the same start and end is a problem on hours', () => {
    expect(
      validateDraft(setHoursBetween(fresh(), '22:00', '06:00', ZONE), [], ctx).hours,
    ).toBeUndefined();
    expect(validateDraft(setHoursBetween(fresh(), '09:00', '09:00', ZONE), [], ctx).hours).toBe(
      'Start and end are the same time',
    );
  });
  it('a window zone unlike the account is kept when its hours are edited', () => {
    const d = setHoursBetween(draftFromJob(CORPUS.windowParis!), '20:00', '05:00', ZONE);
    expect(d.window).toEqual({
      start: '20:00',
      end: '05:00',
      timezone: 'Europe/Paris',
      days: [1, 2, 3, 4, 5],
    });
    expect(activeTime(d, ZONE).zone).toBe('Europe/Paris');
    expect(toBody(d).body).toEqual({ window: d.window });
  });
  it('the window of a stored job reads back without a change', () => {
    expect(activeTime(draftFromJob(CORPUS.windowAllDaySomeDays!), ZONE)).toMatchObject({
      days: 'some',
      weekdays: [6, 7],
      hours: 'all',
    });
    expect(activeTime(draftFromJob(CORPUS.windowParis!), ZONE)).toMatchObject({
      days: 'some',
      hours: 'between',
      start: '22:00',
      end: '06:00',
    });
  });
});

describe('first day and last day', () => {
  it('lift out of the date filter and read back in the zone', () => {
    const a = activeTime(draftFromJob(CORPUS.dated!), ZONE);
    expect(a).toMatchObject({ firstDay: '2027-01-04', lastDay: '2027-03-31' });
  });
  it('first day is the start of that day in the zone; last day is its end', () => {
    let d = setFirstDay(fresh(), '2027-01-04', ZONE);
    d = setLastDay(d, '2027-03-31', ZONE);
    // London is on GMT on 4 January and on BST at the end of 31 March.
    expect(d.dates).toEqual({
      start: '2027-01-04T00:00:00.000Z',
      stop: '2027-03-31T22:59:59.999Z',
    });
    expect(activeTime(d, ZONE)).toMatchObject({ firstDay: '2027-01-04', lastDay: '2027-03-31' });
    expect(setLastDay(setFirstDay(d, '', ZONE), '', ZONE).dates).toEqual({
      start: null,
      stop: null,
    });
  });
  it('days at the end of a month and the clocks changing', () => {
    expect(new Date(endOfDay('2027-01-31', 'UTC')).toISOString()).toBe('2027-01-31T23:59:59.999Z');
    expect(new Date(endOfDay('2027-02-28', 'UTC')).toISOString()).toBe('2027-02-28T23:59:59.999Z');
    expect(new Date(endOfDay('2028-02-28', 'UTC')).toISOString()).toBe('2028-02-28T23:59:59.999Z');
    // The day clocks go forward in London is 23 hours long; the day they go back is 25.
    expect(
      endOfDay('2027-03-28', 'Europe/London') - startOfDay('2027-03-28', 'Europe/London'),
    ).toBe(23 * 3_600_000 - 1);
    expect(
      endOfDay('2027-10-31', 'Europe/London') - startOfDay('2027-10-31', 'Europe/London'),
    ).toBe(25 * 3_600_000 - 1);
  });
  it('a last day before the first is a problem on dates', () => {
    let d = setFirstDay(fresh(), '2027-03-31', ZONE);
    d = setLastDay(d, '2027-01-04', ZONE);
    expect(validateDraft(d, [], ctx).dates).toBeDefined();
  });
  it('the date filter saves as the filter text the server reads', () => {
    const d = setLastDay(setFirstDay(fresh(), '2027-01-04', ZONE), '2027-03-31', ZONE);
    const body = toBody(d);
    expect(body.kind === 'create' && body.body.filter).toContain(
      'now >= "2027-01-04T00:00:00.000Z"',
    );
  });
});

describe('words for the limits and the next run', () => {
  it('names days the way a person would', () => {
    expect(weekdayWords([1, 2, 3, 4, 5])).toBe('Monday to Friday');
    expect(weekdayWords([6, 7])).toBe('Saturday and Sunday');
    expect(weekdayWords([1, 3, 5])).toBe('Monday, Wednesday and Friday');
    expect(weekdayWords([1, 2, 3, 5])).toBe('Monday to Wednesday and Friday');
    expect(weekdayWords([1, 2])).toBe('Monday and Tuesday');
    expect(weekdayWords([1, 2, 3, 4, 5, 6, 7])).toBe('Every day');
  });
  it('writes the design example', () => {
    let d = setScheduleText(fresh(), 'every 5 minutes');
    d = setDays(d, 'some', ZONE);
    d = setHoursBetween(d, '09:00', '17:00', ZONE);
    d = setFirstDay(d, '2027-01-04', ZONE);
    d = setLastDay(d, '2027-03-31', ZONE);
    const s = scheduleSummary(d, ctx);
    expect(s.limits).toBe('Monday to Friday, 09:00 to 17:00, from 4 January to 31 March');
    expect(s.next).toBe('Mon 4 January at 09:00');
    expect(s.lines).toEqual([s.limits, 'Next Mon 4 January at 09:00']);
  });
  it('says only what limits there are', () => {
    expect(scheduleSummary(fresh(), ctx).limits).toBeNull();
    const d = setLastDay(fresh(), '2027-03-31', ZONE);
    expect(scheduleSummary(d, ctx).limits).toBe('until 31 March');
    expect(scheduleSummary(setFirstDay(fresh(), '2027-03-31', ZONE), ctx).limits).toBe(
      'from 31 March',
    );
  });
  it('adds the year for a date far off', () => {
    const d = setLastDay(fresh(), '2028-03-31', ZONE);
    expect(scheduleSummary(d, ctx).limits).toBe('until 31 March 2028');
  });
  it('names the zone only when it is not the account zone', () => {
    expect(scheduleSummary(fresh(), ctx).zone).toBeNull();
    expect(scheduleSummary(setScheduleZone(fresh(), 'Europe/Paris'), ctx).zone).toBe(
      'Europe/Paris',
    );
    expect(
      scheduleSummary(setScheduleZone(fresh(), 'UTC'), { zone: 'Etc/UTC', now: NOW }).zone,
    ).toBeNull();
    expect(scheduleSummary(setScheduleZone(fresh(), 'UTC'), ctx).zone).toBe('UTC');
  });
  it('says today, tomorrow, or the day', () => {
    const base = Date.UTC(2026, 11, 28, 12, 0);
    expect(whenWords(Date.UTC(2026, 11, 28, 13, 10), base, 'UTC')).toBe('today at 13:10');
    expect(whenWords(Date.UTC(2026, 11, 29, 9, 0), base, 'UTC')).toBe('tomorrow at 09:00');
    expect(whenWords(Date.UTC(2027, 0, 4, 9, 0), base, 'UTC')).toBe('Mon 4 January at 09:00');
    expect(whenWords(Date.UTC(2026, 11, 31, 23, 30), base, 'Europe/Paris')).toBe(
      'Fri 1 January at 00:30',
    );
  });
});

describe('next run', () => {
  it('finds the next fire of an ordinary cron', () => {
    const d = setScheduleText(fresh(), 'every day at 9am');
    expect(nextRun(d, ctx)).toBe(Date.UTC(2026, 11, 29, 9, 0));
    const every5 = setScheduleText(fresh(), 'every 5 minutes');
    expect(nextRun(every5, ctx)).toBe(Date.UTC(2026, 11, 28, 13, 10));
  });
  it('skips fires outside the window and the dates', () => {
    let d = setScheduleText(fresh(), 'every day at 7am and 10am'); // not expressible: stays the old cron
    d = setScheduleText(fresh(), 'every hour');
    d = setHoursBetween(setDays(d, 'some', ZONE), '09:00', '17:00', ZONE);
    // Monday 28 December 13:05: the next on the hour is 14:00 the same day.
    expect(nextRun(d, ctx)).toBe(Date.UTC(2026, 11, 28, 14, 0));
    const late = { zone: ZONE, now: Date.UTC(2026, 11, 28, 18, 30) };
    expect(nextRun(d, late)).toBe(Date.UTC(2026, 11, 29, 9, 0));
    // Friday evening: Monday morning.
    const friday = { zone: ZONE, now: Date.UTC(2027, 0, 1, 18, 30) };
    expect(nextRun(d, friday)).toBe(Date.UTC(2027, 0, 4, 9, 0));
  });
  it('says nothing, quickly, when no fire ever lands in the active time', () => {
    // 07:00 on Mondays, but only 09:00 to 17:00 is allowed: there is no next run.
    const d = setHoursBetween(
      setScheduleText(fresh(), 'every monday at 7am'),
      '09:00',
      '17:00',
      ZONE,
    );
    const started = Date.now();
    expect(nextRun(d, ctx)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1500);
  });
  it('says at once that a schedule never meets its active time, and finds one that rarely does', () => {
    const weekend = { start: '00:00', end: '23:59', timezone: ZONE, days: [6, 7] };
    const monday = { ...setScheduleText(fresh(), '* * * * 1'), window: weekend };
    const began = performance.now();
    expect(nextRun(monday, ctx)).toBeNull();
    // It runs on every keystroke.
    expect(performance.now() - began).toBeLessThan(1000);
    const often = { ...setScheduleText(fresh(), '* * * * *'), window: weekend };
    expect(nextRun(often, ctx)).toBe(Date.UTC(2027, 0, 2, 0, 0));
    // The 1st of a month on a weekend: 1 May 2027 is a Saturday.
    const first = { ...setScheduleText(fresh(), '0 9 1 * *'), window: weekend };
    expect(nextRun(first, ctx)).toBe(Date.UTC(2027, 4, 1, 8, 0));
  });
  it('finds the fire in a window that runs past midnight', () => {
    const night = { start: '22:00', end: '02:00', timezone: ZONE, days: [5] };
    const d = { ...setScheduleText(fresh(), '30 1 * * *'), window: night };
    // The part after midnight belongs to Friday, so it is Saturday 2 January at 01:30.
    expect(nextRun(d, ctx)).toBe(Date.UTC(2027, 0, 2, 1, 30));
  });
  it('starts no sooner than the first day', () => {
    const d = setFirstDay(setScheduleText(fresh(), 'every day at 9am'), '2027-01-04', ZONE);
    expect(nextRun(d, ctx)).toBe(Date.UTC(2027, 0, 4, 9, 0));
  });
  it('is null after the last day', () => {
    const d = setLastDay(setScheduleText(fresh(), 'every day at 9am'), '2026-12-28', ZONE);
    expect(nextRun(d, ctx)).toBeNull();
  });
  it('holds the wall time across the clocks changing', () => {
    // 09:00 London every day: 09:00 GMT before the change, 09:00 BST (08:00 UTC) after.
    const cron = '0 9 * * *';
    const before = Date.UTC(2027, 2, 27, 12, 0);
    expect(nextCronFire(cron, 'Europe/London', before)).toBe(Date.UTC(2027, 2, 28, 8, 0));
    const after = Date.UTC(2027, 9, 30, 12, 0);
    expect(nextCronFire(cron, 'Europe/London', after)).toBe(Date.UTC(2027, 9, 31, 9, 0));
  });
  it('skips the hour that does not exist and takes a month end properly', () => {
    expect(nextCronFire('30 1 * * *', 'Europe/London', Date.UTC(2027, 2, 27, 12, 0))).toBe(
      Date.UTC(2027, 2, 29, 0, 30),
    );
    expect(nextCronFire('0 8 31 * *', 'UTC', Date.UTC(2027, 3, 1))).toBe(
      Date.UTC(2027, 4, 31, 8, 0),
    );
    expect(nextCronFire('0 8 29 2 *', 'UTC', Date.UTC(2027, 0, 1))).toBe(
      Date.UTC(2028, 1, 29, 8, 0),
    );
    expect(nextCronFire('0 8 31 4 *', 'UTC', Date.UTC(2027, 0, 1))).toBeNull();
  });
  it('a stored recurrence reports the server’s next fire; an edited one cannot say', () => {
    const job = { ...CORPUS.oneOffRecurrence!, nextFireAt: NOW + 5000 } as never;
    expect(nextRun(draftFromJob(job), ctx)).toBe(NOW + 5000);
    const edited = setHoursBetween(draftFromJob(job), '09:00', '17:00', ZONE);
    expect(nextRun(edited, ctx)).toBeNull();
  });
});
