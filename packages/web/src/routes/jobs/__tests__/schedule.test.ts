import { describe, expect, it } from 'vitest';
import { shortCron, shortSchedule, triggerFromText } from '../model/schedule.js';

describe('shortCron', () => {
  it.each([
    ['0 7 * * 1', 'Mon 07:00'],
    ['30 18 * * *', 'Daily 18:30'],
    ['0 8 * * 1-5', 'Weekdays 08:00'],
    ['0 9 * * 6,0', 'Weekends 09:00'],
    ['0 9 * * 1,3,5', 'Mon Wed Fri 09:00'],
    ['*/15 * * * *', 'Every 15 min'],
    ['0 */4 * * *', 'Every 4 h'],
    ['0 7 * * 7', 'Sun 07:00'],
  ])('%s → %s', (cron, label) => expect(shortCron(cron)).toBe(label));

  it.each(['0 7 1 * *', '0 7-9 * * *', '* * * * * *', '0 7 * * MON'])(
    'declines %s rather than guess',
    (cron) => expect(shortCron(cron)).toBeNull(),
  );
});

describe('shortSchedule', () => {
  it('names a webhook by its source', () => {
    expect(shortSchedule({ type: 'webhook', check: { type: 'none' }, preset: 'todoist' })).toBe(
      'Todoist',
    );
    expect(shortSchedule({ type: 'webhook', check: { type: 'none' }, preset: 'github' })).toBe(
      'GitHub',
    );
    expect(shortSchedule({ type: 'webhook', check: { type: 'none' } })).toBe('Webhook');
  });
  it('adds the zone only when it is not the viewer’s', () => {
    const t = { type: 'cron' as const, expression: '0 7 * * 1', timezone: 'Europe/London' };
    expect(shortSchedule(t, 'Europe/London')).toBe('Mon 07:00');
    expect(shortSchedule(t, 'America/New_York')).toMatch(/^Mon 07:00 /);
  });
  it('falls back to the long description for shapes it cannot shorten', () => {
    expect(shortSchedule({ type: 'cron', expression: '0 7 1 * *' }, 'UTC')).not.toBe('');
  });
  it('words the follows condition', () => {
    expect(shortSchedule({ type: 'follows', jobId: 'a' })).toBe('After success');
    expect(shortSchedule({ type: 'follows', jobId: 'a', on: 'any' })).toBe('After a run');
  });
});

describe('triggerFromText', () => {
  it('turns a phrase into a cron trigger in the given zone', () => {
    expect(triggerFromText('every weekday at 9am', 'Europe/London')).toEqual({
      type: 'cron',
      expression: '0 9 * * 1-5',
      timezone: 'Europe/London',
    });
  });
  it('leaves UTC as an absent zone', () => {
    expect(triggerFromText('every 15 minutes', 'UTC')).toEqual({
      type: 'cron',
      expression: '*/15 * * * *',
    });
  });
  it('says null for what the parser cannot place', () => {
    expect(triggerFromText('every other week', 'UTC')).toBeNull();
    expect(triggerFromText('', 'UTC')).toBeNull();
  });
});
