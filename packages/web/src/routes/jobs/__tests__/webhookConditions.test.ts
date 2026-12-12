import { describe, expect, it } from 'vitest';
import jsonata from 'jsonata';
import { compileConditions, parseConditions, type Condition } from '../editor/conditions.js';

const rows: Condition[] = [
  { field: 'event_name', op: 'is', value: 'item:added' },
  { field: 'event_data.project_id', op: 'is not', value: '2203306141' },
  { field: 'headers.x-github-event', op: 'contains', value: 'pu"sh' },
  { field: 'event_data.labels', op: 'exists', value: '' },
];

describe('Only when conditions', () => {
  it('compile to one expression and read back as the same rows', () => {
    const expr = compileConditions(rows);
    expect(expr).toContain('headers."x-github-event"');
    expect(parseConditions(expr)).toEqual(rows);
  });

  it('an empty filter is no rows', () => {
    expect(parseConditions('')).toEqual([]);
    expect(compileConditions([])).toBe('');
  });

  it('evaluate as they read, including a number sent where text was typed', async () => {
    const request = {
      payload: { event_name: 'item:added', event_data: { project_id: 2203306141, labels: ['a'] } },
      headers: { 'x-github-event': 'pu"sh' },
    };
    const run = (r: Condition[]): Promise<unknown> =>
      jsonata(compileConditions(r)).evaluate(request);
    expect(await run(rows.slice(0, 1))).toBe(true);
    expect(await run([{ field: 'event_data.project_id', op: 'is', value: '2203306141' }])).toBe(
      true,
    );
    expect(await run(rows.slice(1, 2))).toBe(false);
    expect(await run(rows.slice(2))).toBe(true);
    // A missing field is "not" the value, and does not exist.
    expect(await run([{ field: 'nope', op: 'is not', value: 'x' }])).toBe(true);
    expect(await run([{ field: 'nope', op: 'exists', value: '' }])).toBe(false);
  });

  it('read a plain comparison written by hand', () => {
    expect(parseConditions('payload.event_name = "item:added" and payload.x != "1"')).toEqual([
      { field: 'event_name', op: 'is', value: 'item:added' },
      { field: 'x', op: 'is not', value: '1' },
    ]);
  });

  it('give up on what rows cannot say, so the expression is shown as it is', () => {
    for (const expr of [
      'payload.a > 3',
      'payload.a = "x" or payload.b = "y"',
      '$count(payload.items) > 1',
      'payload.a = "x" and now >= "2027-01-01"',
    ]) {
      expect(parseConditions(expr), expr).toBeNull();
    }
  });

  it('keeps an "and" inside a value as part of the value', () => {
    const r: Condition[] = [{ field: 'text', op: 'contains', value: 'this and that' }];
    expect(parseConditions(compileConditions(r))).toEqual(r);
  });
});
