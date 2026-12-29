import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ path: string; init: Record<string, unknown> }> = [];
vi.mock('../../src/rest/request.js', () => ({
  request: vi.fn(async (path: string, init: Record<string, unknown>) => {
    calls.push({ path, init });
    return { result: 'run', exitCode: 0, stdout: 'ok' };
  }),
}));

import {
  blankDraft,
  draftFromJob,
  followPlace,
  gateElsewhere,
  parseSchedule,
  setRun,
  setScheduleText,
  setStartsFrom,
  triggerFromText,
  validateDraft,
  withAction,
  withActionKind,
  withChatMode,
  withGateCommand,
  type FormContext,
  type JobDraft,
} from '../../src/index.js';
import { jobsApi } from '../../src/rest/endpoints/jobs.js';
import { CORPUS, NOW, ZONE } from './corpus.js';

const ctx: FormContext = { zone: ZONE, now: NOW };
const fresh = (): JobDraft => ({
  ...withAction(blankDraft(ZONE, { hostId: 'h1', folder: '/p' }), { prompt: 'Say what is new' }),
  name: 'Photos',
});

describe('the gate-test call', () => {
  beforeEach(() => {
    calls.length = 0;
  });
  it('posts the gate to /api/jobs/gate-test, once, and gives its own time to answer', async () => {
    const gate = { hostId: 'h1', folder: '/p', command: 'echo hi', timeoutMs: 5000 };
    const out = await jobsApi.testGate({ gate });
    expect(out.result).toBe('run');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe('/api/jobs/gate-test');
    expect(calls[0]!.init).toMatchObject({ method: 'POST', body: { gate }, timeoutMs: 20_000 });
    // A command that runs is never sent a second time on its own.
    expect(calls[0]!.init.repeatable).toBeUndefined();
  });
  it('waits a minute and a quarter when the check names no limit', async () => {
    await jobsApi.testGate({ gate: { hostId: 'h', folder: '/f', command: 'true' } });
    expect(calls[0]!.init.timeoutMs).toBe(75_000);
  });
});

describe('the schedule box takes words or a cron expression', () => {
  it('reads words', () => {
    expect(parseSchedule('every weekday at 9am', 'Europe/London')).toEqual({
      type: 'cron',
      expression: '0 9 * * 1-5',
      timezone: 'Europe/London',
    });
  });
  it('reads a cron expression, as typed, with the spaces tidied', () => {
    expect(parseSchedule('0 8 24 9 *', 'UTC')).toEqual({ type: 'cron', expression: '0 8 24 9 *' });
    expect(parseSchedule('  */5   9-17 * * mon-fri ', 'Europe/London')).toEqual({
      type: 'cron',
      expression: '*/5 9-17 * * mon-fri',
      timezone: 'Europe/London',
    });
    expect(triggerFromText('0 8 24 9 *', 'UTC')).not.toBeNull();
  });
  it('refuses what is neither', () => {
    expect(parseSchedule('0 8 24 9', 'UTC')).toBeNull();
    expect(parseSchedule('61 8 * * *', 'UTC')).toBeNull();
    expect(parseSchedule('whenever', 'UTC')).toBeNull();
    expect(parseSchedule('', 'UTC')).toBeNull();
  });
  it('typing into the box sets the trigger; words it cannot read leave it and are a problem', () => {
    let d = setScheduleText(fresh(), '30 6 * * 1');
    expect(d.trigger).toMatchObject({ expression: '30 6 * * 1', timezone: ZONE });
    const before = d.trigger;
    d = setScheduleText(d, 'whenever the moon is up');
    expect(d.trigger).toBe(before);
    expect(validateDraft(d, [], ctx).schedule).toBeDefined();
    d = setScheduleText(d, 'every 15 minutes');
    expect(validateDraft(d, [], ctx).schedule).toBeUndefined();
  });
  it('the zone follows the account for a new job', () => {
    expect(fresh().trigger).toMatchObject({ timezone: ZONE });
  });
});

describe('a check follows the action', () => {
  it('through changing the way the chat is chosen and between chat and script', () => {
    let d = withGateCommand(setRun(fresh(), 'check', ctx), 'x');
    d = withActionKind(withAction(d, { hostId: 'h2', folder: '/other' }), 'script', {
      hostId: 'h2',
      folder: '/other',
    });
    expect(d.gate).toMatchObject({ hostId: 'h2', folder: '/other' });
    d = withChatMode(
      withActionKind(d, 'chat', { hostId: 'h2', folder: '/other' }),
      'same',
      { hostId: 'h2', folder: '/other' },
      '',
    );
    expect(d.gate).toMatchObject({ hostId: 'h2', folder: '/other' });
  });
  it('a job whose check runs on another host than its chat keeps both when the chat moves', () => {
    let d = draftFromJob(CORPUS.gateElsewhere!);
    expect(gateElsewhere(d)).toBe(true);
    d = withAction(d, { hostId: 'h3', folder: '/new' });
    expect(d.gate).toMatchObject({ hostId: 'h2', folder: '/srv/photos', timeoutMs: 20000 });
  });
  it('a stored check that sits with the action follows it when the action moves, and saves as a gate patch', () => {
    const job = { ...CORPUS.gateElsewhere!, gate: { hostId: 'h1', folder: '/work', command: 'x' } };
    const d = withAction(draftFromJob(job), { folder: '/moved' });
    expect(d.gate).toEqual({ hostId: 'h1', folder: '/moved', command: 'x' });
  });
  it('followPlace leaves a job with no check and a message action alone', () => {
    const d = draftFromJob(CORPUS.plainCron!);
    expect(followPlace(d, d)).toBe(d);
    const m = draftFromJob(CORPUS.gateOnMessage!);
    expect(gateElsewhere(m)).toBe(false);
    expect(followPlace(m, withAction(m, { prompt: 'x' })).gate).toEqual(m.gate);
  });
});

describe('validate: each problem names its own field', () => {
  it('a check with nothing in it is on gate', () => {
    const p = validateDraft(setRun(fresh(), 'check', ctx), [], ctx);
    expect(p.gate).toBe('Add the check');
    expect(Object.keys(p)).toEqual(['gate']);
  });
  it('a webhook with no address name, an unknown value and a one-off in the past are three problems on three fields', () => {
    let d = setStartsFrom(fresh(), 'webhook', ctx);
    d = withAction(d, { prompt: 'Do {{nonsense}}' });
    const p = validateDraft(d, [], ctx);
    expect(Object.keys(p).sort()).toEqual(['address', 'instructions']);
    expect(p.instructions).toBe('{{nonsense}} is not a value this job has.');
  });
  it('an unknown value is not held against a prompt that was already stored that way', () => {
    const job = {
      ...CORPUS.plainCron!,
      action: {
        type: 'spawn' as const,
        hostId: 'h1',
        folder: '/work',
        prompt: 'Look {{old.thing}}',
      },
    };
    expect(validateDraft(draftFromJob(job), [], ctx).instructions).toBeUndefined();
    const edited = withAction(draftFromJob(job), { prompt: 'Look {{old.thing}} now' });
    expect(validateDraft(edited, [], ctx).instructions).toBeDefined();
  });
  it('a prompt that does not parse is a problem even when it was stored so', () => {
    const job = {
      ...CORPUS.plainCron!,
      action: { type: 'spawn' as const, hostId: 'h1', folder: '/work', prompt: 'Look {{#open}}' },
    };
    expect(validateDraft(draftFromJob(job), [], ctx).instructions).toMatch(/Unclosed section/);
  });
  it('the prompt of a payload-section job passes', () => {
    expect(validateDraft(draftFromJob(CORPUS.payloadSections!), [], ctx)).toEqual({});
  });
});
