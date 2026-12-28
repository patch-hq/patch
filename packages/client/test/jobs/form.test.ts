import { describe, expect, it } from 'vitest';
import {
  blankDraft,
  checkEvery,
  checkEveryText,
  choiceOf,
  draftFromJob,
  newDraft,
  onceTime,
  scheduleBoxText,
  setCheckEvery,
  setKind,
  setOnceDate,
  setOnceTime,
  setRun,
  setRunsWhen,
  setScheduleText,
  setStartsFrom,
  shapeOf,
  toBody,
  validateDraft,
  withAction,
  withGateCommand,
  withGatePlace,
  gateElsewhere,
  type FormContext,
  type JobDraft,
} from '../../src/index.js';
import { CORPUS, NOW, ZONE } from './corpus.js';

const ctx: FormContext = { zone: ZONE, now: NOW };
const fresh = (): JobDraft => blankDraft(ZONE, { hostId: 'h1', folder: '/photos' });
const withPrompt = (d: JobDraft): JobDraft => withAction(d, { prompt: 'Say what is new' });

describe('a new job', () => {
  it('starts as a repeating schedule in the account zone with no check', () => {
    const d = fresh();
    expect(choiceOf(d)).toEqual({
      kind: 'repeats',
      startsFrom: 'schedule',
      runsWhen: null,
      run: 'always',
    });
    expect(d.trigger).toMatchObject({ type: 'cron', timezone: ZONE });
  });
  it('takes UTC as an absent zone', () => {
    expect(blankDraft('UTC', null).trigger).not.toHaveProperty('timezone');
    expect(blankDraft('', null).trigger).not.toHaveProperty('timezone');
  });
});

describe('Run: every time / check passes', () => {
  it('a new check takes the job host and folder', () => {
    const d = setRun(fresh(), 'check', ctx);
    expect(d.gate).toEqual({ hostId: 'h1', folder: '/photos', command: '' });
    expect(choiceOf(d).run).toBe('check');
  });
  it('keeps the command typed when switched off and on again', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'echo hi');
    d = setRun(d, 'always', ctx);
    expect(d.gate).toBeNull();
    expect(setRun(d, 'check', ctx).gate?.command).toBe('echo hi');
  });
  it('follows the action when it moves', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'x');
    d = withAction(d, { hostId: 'h2', folder: '/other' });
    expect(d.gate).toMatchObject({ hostId: 'h2', folder: '/other' });
  });
  it('a check put somewhere else stays there', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'x');
    d = withGatePlace(d, { hostId: 'h3', folder: '/srv' });
    expect(gateElsewhere(d)).toBe(true);
    d = withAction(d, { hostId: 'h2', folder: '/other' });
    expect(d.gate).toMatchObject({ hostId: 'h3', folder: '/srv' });
  });
  it('a check stashed while off still lands where the action then is, if it followed it', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'x');
    d = setRun(d, 'always', ctx);
    d = withAction(d, { hostId: 'h2', folder: '/other' });
    expect(setRun(d, 'check', ctx).gate).toMatchObject({
      hostId: 'h2',
      folder: '/other',
      command: 'x',
    });
  });
  it('a stored check on another host, with a time limit, edits without losing either', () => {
    let d = draftFromJob(CORPUS.gateElsewhere!);
    d = withGateCommand(d, 'ls');
    expect(d.gate).toEqual({
      hostId: 'h2',
      folder: '/srv/photos',
      command: 'ls',
      timeoutMs: 20000,
    });
    expect(toBody(d).body).toEqual({ gate: d.gate });
  });
  it('a job whose action has no place of its own takes the place it is given', () => {
    const d = draftFromJob(CORPUS.plainCron!);
    const msg = newDraft({ action: { type: 'message', chatId: 'c', prompt: 'p' } });
    expect(
      setRun(msg, 'check', { ...ctx, where: { hostId: 'h5', folder: '/w' } }).gate,
    ).toMatchObject({
      hostId: 'h5',
      folder: '/w',
    });
    expect(d.gate).toBeNull();
  });
});

describe('Repeats and One-off', () => {
  it('the schedule typed survives a visit to One-off and a webhook', () => {
    let d = setScheduleText(fresh(), 'every weekday at 8:30');
    const typed = d.trigger;
    d = setKind(d, 'oneOff', ctx);
    expect(d.oneOff).toBe(true);
    d = setKind(d, 'repeats', ctx);
    expect(d.trigger).toEqual(typed);
    expect(scheduleBoxText(d)).toBe('every weekday at 8:30');
    d = setStartsFrom(d, 'webhook', ctx);
    expect(d.trigger).toMatchObject({ type: 'webhook', address: '' });
    expect(d.address).not.toBeNull();
    d = setStartsFrom(d, 'schedule', ctx);
    expect(d.trigger).toEqual(typed);
  });
  it('the check survives going to One-off and back, and a one-off time too', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'test -f go');
    d = setKind(d, 'oneOff', ctx);
    expect(choiceOf(d).runsWhen).toBe('check');
    expect(d.gate?.command).toBe('test -f go');
    d = setRunsWhen(d, 'time', ctx);
    expect(d.gate).toBeNull();
    d = setOnceDate(d, '2027-03-05', ctx);
    d = setOnceTime(d, '14:15', ctx);
    d = setRunsWhen(d, 'check', ctx);
    expect(d.gate?.command).toBe('test -f go');
    d = setRunsWhen(d, 'time', ctx);
    expect(onceTime(d, ctx)).toEqual({ date: '2027-03-05', time: '14:15' });
    d = setKind(d, 'repeats', ctx);
    expect(d.gate?.command).toBe('test -f go');
    expect(d.oneOff).toBe(false);
  });
  it('a check chosen to run every time is not brought back by a trip through One-off', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'x');
    d = setRun(d, 'always', ctx);
    d = setKind(d, 'oneOff', ctx);
    d = setKind(d, 'repeats', ctx);
    expect(d.gate).toBeNull();
    expect(choiceOf(d).run).toBe('always');
  });
  it('One-off from a webhook opens on One-off webhook; from a schedule with a check, on the check', () => {
    expect(choiceOf(setKind(setStartsFrom(fresh(), 'webhook', ctx), 'oneOff', ctx)).runsWhen).toBe(
      'webhook',
    );
    const checked = setRun(fresh(), 'check', ctx);
    expect(choiceOf(setKind(checked, 'oneOff', ctx)).runsWhen).toBe('check');
    expect(choiceOf(setKind(fresh(), 'oneOff', ctx)).runsWhen).toBe('time');
  });
  it('refuses a move that the shape does not have', () => {
    expect(() => setStartsFrom(setKind(fresh(), 'oneOff', ctx), 'webhook', ctx)).toThrow();
    expect(() => setRunsWhen(fresh(), 'time', ctx)).toThrow();
    expect(() => setRun(setKind(fresh(), 'oneOff', ctx), 'check', ctx)).toThrow();
  });
  it('a one-off webhook keeps the new address typed through a visit elsewhere', () => {
    let d = setStartsFrom(fresh(), 'webhook', ctx);
    d = { ...d, address: { ...d.address!, name: 'Todoist' } };
    d = setStartsFrom(setStartsFrom(d, 'schedule', ctx), 'webhook', ctx);
    expect(d.address?.name).toBe('Todoist');
  });
});

describe('a one-off at a time', () => {
  const oneOff = (): JobDraft => withPrompt(setKind(fresh(), 'oneOff', ctx));

  it('starts tomorrow at 09:00 and stores a cron for that minute with oneOff', () => {
    const d = oneOff();
    expect(onceTime(d, ctx)).toEqual({ date: '2026-12-29', time: '09:00' });
    expect(d.trigger).toEqual({ type: 'cron', expression: '0 9 29 12 *', timezone: ZONE });
    expect(toBody(d)).toMatchObject({ kind: 'create', body: { oneOff: true } });
  });
  it('typing a date and time rewrites the cron', () => {
    let d = setOnceDate(oneOff(), '2027-09-24', ctx);
    d = setOnceTime(d, '08:05', ctx);
    expect(d.trigger).toMatchObject({ expression: '5 8 24 9 *' });
  });
  it('end-of-month dates are real days', () => {
    let d = setOnceDate(oneOff(), '2027-01-31', ctx);
    expect(d.trigger).toMatchObject({ expression: '0 9 31 1 *' });
    d = setOnceDate(d, '2027-02-28', ctx);
    expect(d.trigger).toMatchObject({ expression: '0 9 28 2 *' });
    d = setOnceDate(d, '2027-04-31', ctx);
    // 31 April is not a day: typed text is kept, the trigger is not moved, and the form says so.
    expect(d.trigger).toMatchObject({ expression: '0 9 28 2 *' });
    expect(onceTime(d, ctx)?.date).toBe('2027-04-31');
    expect(validateDraft(withPrompt(d), [], ctx).when).toBe('Not a date that exists');
  });
  it('a date in the past is a problem, and so is a half-typed one', () => {
    let d = setOnceDate(oneOff(), '2026-12-27', ctx);
    expect(validateDraft(d, [], ctx).when).toBe('That time has passed');
    d = setOnceDate(d, '', ctx);
    expect(validateDraft(d, [], ctx).when).toBe('Pick a date');
    d = setOnceDate(d, '2027-01-02', ctx);
    d = setOnceTime(d, '', ctx);
    expect(validateDraft(d, [], ctx).when).toBe('Pick a time');
  });
  it('today, later than now, is fine; earlier is not', () => {
    const later = setOnceTime(setOnceDate(oneOff(), '2026-12-28', ctx), '13:30', ctx);
    expect(validateDraft(later, [], ctx).when).toBeUndefined();
    const earlier = setOnceTime(setOnceDate(oneOff(), '2026-12-28', ctx), '12:30', ctx);
    expect(validateDraft(earlier, [], ctx).when).toBe('That time has passed');
  });
  it('a day more than a year off, whose month and day come round sooner, is refused', () => {
    const far = setOnceDate(oneOff(), '2028-06-01', ctx);
    expect(validateDraft(far, [], ctx).when).toBe('Pick a day within the next year');
    // 29 February only comes round in leap years, so the leap day itself is the first such day.
    const leap = setOnceDate(oneOff(), '2028-02-29', ctx);
    expect(validateDraft(leap, [], ctx).when).toBeUndefined();
  });
  it('a time the clocks skip is refused, and the hour the clocks repeat is the first of the two', () => {
    const london = { zone: 'Europe/London', now: Date.UTC(2027, 2, 1) };
    let d = withPrompt(
      setKind(blankDraft('Europe/London', { hostId: 'h', folder: '/f' }), 'oneOff', london),
    );
    d = setOnceTime(setOnceDate(d, '2027-03-28', london), '01:30', london);
    expect(validateDraft(d, [], london).when).toMatch(/does not exist/);
    d = setOnceTime(d, '02:30', london);
    expect(validateDraft(d, [], london).when).toBeUndefined();
    const fall = { zone: 'Europe/London', now: Date.UTC(2027, 9, 1) };
    let e = withPrompt(
      setKind(blankDraft('Europe/London', { hostId: 'h', folder: '/f' }), 'oneOff', fall),
    );
    e = setOnceTime(setOnceDate(e, '2027-10-31', fall), '01:30', fall);
    expect(validateDraft(e, [], fall).when).toBeUndefined();
  });
  it('the date typed is read in the zone of the trigger, not the machine', () => {
    const paris = { zone: 'Europe/Paris', now: NOW };
    const d = setKind(blankDraft('Europe/Paris', null), 'oneOff', paris);
    expect(d.trigger).toMatchObject({ timezone: 'Europe/Paris' });
    // 28 Dec 13:05 UTC is 14:05 in Paris: tomorrow is the 29th either way.
    expect(onceTime(d, paris)?.date).toBe('2026-12-29');
  });
  it('tomorrow is the next calendar day by the account zone, across the date line', () => {
    const late = { zone: 'Pacific/Auckland', now: Date.UTC(2026, 11, 30, 23, 0) }; // 31 Dec 12:00 NZ
    expect(
      onceTime(setKind(blankDraft('Pacific/Auckland', null), 'oneOff', late), late)?.date,
    ).toBe('2027-01-01');
    const endOfMonth = { zone: 'UTC', now: Date.UTC(2027, 0, 31, 10, 0) };
    expect(onceTime(setKind(blankDraft('UTC', null), 'oneOff', endOfMonth), endOfMonth)?.date).toBe(
      '2027-02-01',
    );
  });
  it('switching between time, check and back keeps the date typed', () => {
    let d = setOnceTime(setOnceDate(oneOff(), '2027-05-06', ctx), '10:20', ctx);
    d = setRunsWhen(setRunsWhen(d, 'check', ctx), 'webhook', ctx);
    d = setRunsWhen(d, 'time', ctx);
    expect(onceTime(d, ctx)).toEqual({ date: '2027-05-06', time: '10:20' });
    expect(d.trigger).toMatchObject({ expression: '20 10 6 5 *' });
  });
});

describe('a one-off check', () => {
  const check = (): JobDraft =>
    withGateCommand(setRunsWhen(setKind(fresh(), 'oneOff', ctx), 'check', ctx), 'true');
  it('checks every 5 minutes to start with, and is a cron with a gate and oneOff', () => {
    const d = check();
    expect(d.trigger).toMatchObject({ type: 'cron', expression: '*/5 * * * *' });
    expect(d.oneOff).toBe(true);
    expect(checkEvery(d)).toBe(5);
  });
  it.each([
    ['1', '* * * * *'],
    ['10', '*/10 * * * *'],
    ['60', '0 * * * *'],
    ['120', '0 */2 * * *'],
    ['1440', null],
    ['45', null],
    ['90', null],
    ['abc', null],
  ])('every %s minutes', (typed, expression) => {
    const d = setCheckEvery(check(), typed, ctx);
    expect(checkEveryText(d)).toBe(typed);
    if (expression !== null) expect(d.trigger).toMatchObject({ expression });
    else {
      expect(d.trigger).toMatchObject({ expression: '*/5 * * * *' });
      expect(validateDraft(withPrompt(d), [], ctx).every).toBeDefined();
    }
  });
  it('a stored check every 45 minutes opens without a problem on "every"', () => {
    const d = draftFromJob(CORPUS.oneOffCheckOdd!);
    expect(validateDraft(d, [], ctx).every).toBeUndefined();
    expect(checkEvery(d)).toBeNull();
  });
});

describe('shapes', () => {
  it('names every corpus job', () => {
    for (const job of Object.values(CORPUS)) {
      expect(shapeOf(draftFromJob(job))).toMatch(/^(repeat|once)-/);
    }
  });
});
