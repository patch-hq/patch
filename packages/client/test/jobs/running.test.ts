import { describe, expect, it } from 'vitest';
import {
  appendSettings,
  blankDraft,
  draftFromJob,
  queueSettings,
  runningMode,
  runningOptions,
  setAgeMinutes,
  setAtATime,
  setIdleMinutes,
  setQueueKey,
  setKind,
  setRun,
  setRunningMode,
  setRuns,
  setStartsFrom,
  setWhenFinished,
  toBody,
  validateDraft,
  withAction,
  type FormContext,
} from '../../src/index.js';
import { CORPUS, NOW, ZONE } from './corpus.js';

const ctx: FormContext = { zone: ZONE, now: NOW };
const fresh = () => withAction(blankDraft(ZONE, { hostId: 'h1', folder: '/p' }), { prompt: 'go' });

describe('If already running', () => {
  it('offers Same chat only where the action keeps its chat', () => {
    expect(runningOptions(fresh()).map((o) => o.label)).toEqual(['Start another', 'Queue']);
    const kept = withAction(fresh(), { type: 'continue' });
    expect(runningOptions(kept).map((o) => o.label)).toEqual([
      'Start another',
      'Queue',
      'Same chat',
    ]);
  });
  it('says Skip for a scheduled job with a check, Queue for the rest', () => {
    const scheduled = setRun(fresh(), 'check', ctx);
    expect(runningOptions(scheduled)[1]!.label).toBe('Skip');
    const hook = { ...scheduled, trigger: { type: 'webhook' as const, address: 'a' } };
    expect(runningOptions(hook)[1]!.label).toBe('Queue');
    expect(runningOptions({ ...scheduled, gate: null })[1]!.label).toBe('Queue');
  });
  it('a new scheduled job starts on Skip once it has a check, and goes back without one', () => {
    const checked = setRun(fresh(), 'check', ctx);
    expect(checked.queueing).toEqual({ mode: 'queue', concurrency: 1 });
    expect(setRun(checked, 'always', ctx).queueing).toBeNull();
    expect(setKind(checked, 'oneOff', ctx).queueing).toBeNull();
    expect(setStartsFrom(checked, 'webhook', ctx).queueing).toBeNull();
  });
  it('a choice the person made, and a stored job, are left as they are', () => {
    const chosen = setRunningMode(setRun(fresh(), 'check', ctx), 'parallel');
    expect(runningMode(setRun(setRun(chosen, 'always', ctx), 'check', ctx))).toBe('parallel');
    const one = setAtATime(setRun(fresh(), 'check', ctx), 1);
    expect(setRun(one, 'always', ctx).queueing).toEqual({ mode: 'queue', concurrency: 1 });
    const { gate: _g, concurrency: _c, ...stored } = CORPUS.bareConcurrency!;
    expect(setRun(draftFromJob(stored), 'check', ctx).queueing).toBeNull();
  });
  it('queue sets queueing and clears the older concurrency', () => {
    let d = setRunningMode(draftFromJob(CORPUS.bareConcurrency!), 'parallel');
    expect(d.concurrency).toBeNull();
    d = setRunningMode(d, 'queue');
    // The limit it had comes back with it.
    expect(d.queueing).toEqual({ mode: 'queue', concurrency: 3 });
    d = setAtATime(d, 4);
    expect(d.queueing).toEqual({ mode: 'queue', concurrency: 4 });
    d = setAtATime(d, 3);
    expect(d.queueing).toEqual({ mode: 'queue', concurrency: 3 });
    expect(d.concurrency).toBeNull();
    expect(toBody(d).body).toMatchObject({
      queueing: { mode: 'queue', concurrency: 3 },
      concurrency: null,
    });
    expect(validateDraft(d, [], ctx).queueing).toBeUndefined();
  });
  it('a bare concurrency reads as queue with its number, and is left alone until touched', () => {
    const d = draftFromJob(CORPUS.bareConcurrency!);
    expect(queueSettings(d)).toEqual({ atATime: 3, key: '' });
    expect(toBody(d).body).toEqual({});
    const edited = setAtATime(d, 2);
    expect(edited.concurrency).toBeNull();
    expect(edited.queueing).toEqual({ mode: 'queue', concurrency: 2 });
  });
  it('the key and the limit survive a trip to Start another and back', () => {
    let d = draftFromJob(CORPUS.payloadSections!);
    expect(queueSettings(d)).toEqual({ atATime: 2, key: '{{payload.event_data.id}}' });
    d = setRunningMode(d, 'parallel');
    expect(runningMode(d)).toBe('parallel');
    d = setRunningMode(d, 'queue');
    expect(d.queueing).toEqual({ mode: 'queue', concurrency: 2, key: '{{payload.event_data.id}}' });
  });
  it('setting the key and clearing it', () => {
    let d = setRunningMode(fresh(), 'queue');
    d = setQueueKey(d, '{{payload.id}}');
    expect(d.queueing).toEqual({ mode: 'queue', key: '{{payload.id}}' });
    expect(setQueueKey(d, '').queueing).toEqual({ mode: 'queue' });
  });
  it('a key naming a value the job lacks is a problem on its own field', () => {
    const d = setQueueKey(setRunningMode(fresh(), 'queue'), '{{nonsense}}');
    expect(validateDraft(d, [], ctx).queueKey).toMatch(/not a value this job has/);
  });
  it('Same chat holds the new-chat limits, in minutes', () => {
    let d = setRunningMode(withAction(fresh(), { type: 'continue' }), 'append');
    expect(appendSettings(d)).toEqual({
      idleMinutes: null,
      ageMinutes: null,
      runs: null,
      whenFinished: true,
    });
    d = setIdleMinutes(d, 60);
    d = setAgeMinutes(d, 1440);
    d = setRuns(d, 20);
    d = setWhenFinished(d, false);
    expect(d.queueing).toEqual({
      mode: 'append',
      idleTimeoutMs: 3_600_000,
      resetAfterMs: 86_400_000,
      resetAfterMessages: 20,
    });
    expect(appendSettings(setAgeMinutes(d, null))?.ageMinutes).toBeNull();
    expect(validateDraft(d, [], ctx).queueing).toBeUndefined();
  });
  it('a stored same-chat job reads its limits', () => {
    expect(appendSettings(draftFromJob(CORPUS.appendChat!))).toEqual({
      idleMinutes: 60,
      ageMinutes: null,
      runs: 20,
      whenFinished: true,
    });
  });
  it('Same chat on a job whose chat is not kept is a problem on queueing', () => {
    const d = setRunningMode(fresh(), 'append');
    expect(validateDraft(d, [], ctx).queueing).toBeDefined();
  });
  it('the editors refuse the wrong mode', () => {
    expect(() => setAtATime(fresh(), 2)).toThrow();
    expect(() => setIdleMinutes(fresh(), 2)).toThrow();
  });
});
