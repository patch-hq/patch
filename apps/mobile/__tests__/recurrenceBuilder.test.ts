import { describe, it, expect } from 'vitest';

describe('structured recurrence builder helpers', () => {
  it('round-trips a rule through parse → build', async () => {
    const { parseRecurrenceFields } = await import('@patch/wire');
    const { recurrenceFieldsToRule } = await import('../src/lib/recurrenceBuilder');
    for (const rule of [
      'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=8;BYMINUTE=30',
      'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYHOUR=9;BYMINUTE=0',
      'FREQ=YEARLY;BYDAY=SA;BYSETPOS=-1;BYMONTH=10;BYHOUR=1;BYMINUTE=0',
    ]) {
      expect(recurrenceFieldsToRule(parseRecurrenceFields(rule)!)).toBe(rule);
    }
  });

  it('frequency changes keep the rule parseable', async () => {
    const { parseRecurrenceFields } = await import('@patch/wire');
    const j = await import('../src/lib/recurrenceBuilder');
    const weekly = parseRecurrenceFields('FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=8;BYMINUTE=30')!;
    const yearly = j.withRecurrenceFrequency(weekly, 'YEARLY');
    expect(parseRecurrenceFields(j.recurrenceFieldsToRule(yearly))).not.toBeNull();
    expect(yearly.days).toEqual(['MO']);
    expect(j.withRecurrenceFrequency(yearly, 'WEEKLY').months).toBeNull();
  });

  it('weekday toggle never empties a weekly rule; monthly replaces', async () => {
    const { parseRecurrenceFields } = await import('@patch/wire');
    const j = await import('../src/lib/recurrenceBuilder');
    const w = parseRecurrenceFields('FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0')!;
    expect(j.toggleRecurrenceDay(w, 'MO').days).toEqual(['MO']);
    expect(j.toggleRecurrenceDay(w, 'TU').days).toEqual(['MO', 'TU']);
    const m = parseRecurrenceFields('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=1;BYHOUR=8;BYMINUTE=0')!;
    expect(j.toggleRecurrenceDay(m, 'TU').days).toEqual(['TU']);
  });

  it('a yearly rule holds exactly one month: a month pick replaces, and a frequency change keeps the first', async () => {
    // FREQ=YEARLY;BYMONTH=5,6;BYSETPOS=1 fires once a year (BYSETPOS counts
    // over the whole year's set), not once in each month — so several months
    // under Yearly is a schedule the builder must not be able to build.
    const { parseRecurrenceFields } = await import('@patch/wire');
    const j = await import('../src/lib/recurrenceBuilder');
    const y = parseRecurrenceFields(
      'FREQ=YEARLY;BYDAY=MO;BYSETPOS=1;BYMONTH=5;BYHOUR=9;BYMINUTE=0',
    )!;
    expect(j.toggleRecurrenceMonth(y, 6).months).toEqual([6]);
    expect(j.toggleRecurrenceMonth(y, 5).months).toEqual([5]);
    const m = parseRecurrenceFields(
      'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1;BYMONTH=5,6,7;BYHOUR=9;BYMINUTE=0',
    )!;
    const toYearly = j.withRecurrenceFrequency(m, 'YEARLY');
    expect(toYearly.months).toEqual([5]);
    expect(parseRecurrenceFields(j.recurrenceFieldsToRule(toYearly))).not.toBeNull();
  });

  it('parses 24h times strictly', async () => {
    const j = await import('../src/lib/recurrenceBuilder');
    expect(j.parseTimeHHMM('9:05')).toEqual({ hour: 9, minute: 5 });
    expect(j.parseTimeHHMM('24:00')).toBeNull();
    expect(j.parseTimeHHMM('9')).toBeNull();
  });
});
