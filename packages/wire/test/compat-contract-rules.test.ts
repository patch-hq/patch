// The rules the compatibility contract applies (spec/03 § Compatibility
// contract), on a two-event protocol small enough to read.

import { describe, test, expect } from 'vitest';
import { z } from 'zod';
import { shapesOf, breaksAgainst, extendContract, openEnum } from '../src/index.js';

const proto = (fields: z.ZodRawShape, extra: z.ZodRawShape = {}) =>
  shapesOf(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('a.state'), ...fields }).strict(),
      z.object({ type: z.literal('b.ping'), ...extra }).strict(),
    ]),
  );

const base = proto({
  id: z.string(),
  note: z.string().optional(),
  mode: z.enum(['x', 'y']),
  engine: openEnum(['k1', 'k2']),
  nested: z.object({ n: z.number() }),
});

const whys = (now: ReturnType<typeof proto>) =>
  breaksAgainst(base, now).map((b) => `${b.path}: ${b.why}`);

describe('what is compatible', () => {
  test('the same schemas', () => {
    expect(breaksAgainst(base, base)).toEqual([]);
  });

  test('a new optional field, a new event, a value added to an open list', () => {
    const now = shapesOf(
      z.discriminatedUnion('type', [
        z
          .object({
            type: z.literal('a.state'),
            id: z.string(),
            note: z.string().optional(),
            mode: z.enum(['x', 'y']),
            engine: openEnum(['k1', 'k2', 'k3']),
            nested: z.object({ n: z.number(), more: z.boolean().optional() }),
            added: z.object({ inner: z.string() }).optional(),
            withDefault: z.boolean().default(false),
          })
          .strict(),
        z.object({ type: z.literal('b.ping') }).strict(),
        z.object({ type: z.literal('c.new'), anything: z.string() }).strict(),
      ]),
    );
    expect(breaksAgainst(base, now)).toEqual([]);
  });

  test('a removed optional field', () => {
    expect(
      whys(
        proto({
          id: z.string(),
          mode: z.enum(['x', 'y']),
          engine: openEnum(['k1', 'k2']),
          nested: z.object({ n: z.number() }),
        }),
      ),
    ).toEqual([]);
  });
});

describe('what breaks an older build', () => {
  const variant = (over: z.ZodRawShape) =>
    proto({
      id: z.string(),
      note: z.string().optional(),
      mode: z.enum(['x', 'y']),
      engine: openEnum(['k1', 'k2']),
      nested: z.object({ n: z.number() }),
      ...over,
    });

  test('a new REQUIRED field — older senders do not send it (titleGenerationEnabled, 2026-12)', () => {
    expect(whys(variant({ fresh: z.boolean() }))).toEqual([
      'a.state:fresh: new field is required; older senders do not send it',
    ]);
  });

  test('a removed required field — renamed in place (goalEvalPrompt → goalGuidance, 2026-12)', () => {
    const now = proto({
      note: z.string().optional(),
      mode: z.enum(['x', 'y']),
      engine: openEnum(['k1', 'k2']),
      nested: z.object({ n: z.number() }),
    });
    expect(whys(now)).toEqual(['a.state:id: required field removed']);
  });

  test('a value added to a closed list (ttsBackend: openai, 2026-11)', () => {
    expect(whys(variant({ mode: z.enum(['x', 'y', 'z']) }))[0]).toMatch(
      /^a.state:mode: values added to a closed list \(z\)/,
    );
  });

  test('a value removed from any list', () => {
    expect(whys(variant({ engine: openEnum(['k1']) }))[0]).toMatch(/values removed \(k2\)/);
  });

  test('optional made required, required made optional, a type changed, null allowed', () => {
    expect(
      whys(
        variant({
          id: z.string().optional(),
          note: z.string(),
          nested: z.object({ n: z.string() }),
          mode: z.enum(['x', 'y']).nullable(),
        }),
      ),
    ).toEqual([
      'a.state:id: required became optional; older readers expect it',
      'a.state:note: optional became required; older senders may leave it out',
      'a.state:mode: null now allowed; older readers refuse it',
      'a.state:nested.n: type changed from number to string',
    ]);
  });

  test('a removed event', () => {
    const now = shapesOf(
      z.discriminatedUnion('type', [
        z
          .object({
            type: z.literal('a.state'),
            id: z.string(),
            note: z.string().optional(),
            mode: z.enum(['x', 'y']),
            engine: openEnum(['k1', 'k2']),
            nested: z.object({ n: z.number() }),
          })
          .strict(),
        z.object({ type: z.literal('c.other') }).strict(),
      ]),
    );
    expect(breaksAgainst(base, now).map((b) => b.path)).toEqual(['b.ping:']);
  });

  test('opening a closed list is fine; adding to it is not, until the minimum passes', () => {
    const opened = variant({ mode: openEnum(['x', 'y']) });
    expect(breaksAgainst(base, opened)).toEqual([]);
    // The contract keeps it closed: builds from before the change still read it that way.
    const recorded = extendContract(base, opened);
    expect(recorded['a.state:mode']?.kind).toBe('enum');
    expect(breaksAgainst(recorded, variant({ mode: openEnum(['x', 'y', 'z']) }))[0]?.why).toMatch(
      /closed list/,
    );
  });
});

describe('recording additions', () => {
  test('adds new paths and new open-list values, and changes nothing else', () => {
    const now = proto({
      id: z.string(),
      note: z.string().optional(),
      mode: z.enum(['x', 'y']),
      engine: openEnum(['k1', 'k2', 'k3']),
      nested: z.object({ n: z.number() }),
      extra: z.string().optional(),
    });
    const next = extendContract(base, now);
    expect(next['a.state:extra']).toEqual({ kind: 'string', optional: true });
    expect(next['a.state:engine']?.values).toEqual(['k1', 'k2', 'k3']);
    expect(next['a.state:id']).toEqual(base['a.state:id']);
  });
});
