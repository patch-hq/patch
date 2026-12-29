import { expect, it } from 'vitest';
import { digestOf } from '../../src/permissions/digest.js';

it('reads the same value the same whatever order its keys came in', () => {
  expect(digestOf({ a: 1, b: { c: [1, 2], d: null } })).toBe(
    digestOf({ b: { d: null, c: [1, 2] }, a: 1 }),
  );
});

it.each([
  [{ a: 1 }, { a: '1' }],
  [{ a: [1, 2] }, { a: [2, 1] }],
  [{ a: 1 }, { a: 1, b: null }],
  [{ a: { b: 1 } }, { a: 1, b: 1 }],
  [{ a: ['x', 'y'] }, { a: ['x,y'] }],
])('tells %j from %j', (a, b) => {
  expect(digestOf(a)).not.toBe(digestOf(b));
});
