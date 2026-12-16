import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TelemetryBatch, durationBucket } from '../src/telemetry.js';

/** Every field a batch may carry. Adding one means listing it here, in spec/21 and on the Privacy screen. */
const ALLOWED_FIELDS = [
  'appVersion',
  'calls.completed',
  'calls.failed.audio',
  'calls.failed.connect',
  'calls.failed.microphone',
  'calls.failed.reply',
  'calls.failed.speech',
  'calls.length.*',
  'calls.started',
  'calls.timeToFirstReply.*',
  'crashes',
  'day',
  'dictations.failed',
  'dictations.started',
  'engines.*',
  'installId',
  'osMajor',
  'platform',
  'updates.applied',
  'updates.failed',
];

function fieldPaths(schema: z.ZodTypeAny, prefix = ''): string[] {
  if (schema instanceof z.ZodObject) {
    const keys = Object.keys(schema.shape);
    const bucketed = keys.length > 0 && keys.every((k) => /^[<\d]/.test(k));
    if (bucketed) return [`${prefix}.*`];
    return Object.entries(schema.shape).flatMap(([k, v]) =>
      fieldPaths(v as z.ZodTypeAny, prefix === '' ? k : `${prefix}.${k}`),
    );
  }
  if (schema instanceof z.ZodRecord) return [`${prefix}.*`];
  return [prefix];
}

describe('telemetry schema', () => {
  it('carries exactly the documented fields and no others', () => {
    expect(fieldPaths(TelemetryBatch).sort()).toEqual([...ALLOWED_FIELDS].sort());
  });

  it('refuses a batch with a field that is not on the list', () => {
    const ok = {
      installId: '6f1c1f0e-0f3b-4f5e-9a55-0f5d3d3a1b11',
      day: '2026-12-16',
      appVersion: '0.3.6',
      platform: 'android',
      osMajor: 15,
      calls: {
        started: 1,
        completed: 1,
        failed: { connect: 0, microphone: 0, speech: 0, reply: 0, audio: 0 },
        timeToFirstReply: Object.fromEntries(
          ['<1s', '1-2s', '2-5s', '5-10s', '10s-1m', '1-5m', '5-30m', '30m+'].map((b) => [b, 0]),
        ),
        length: Object.fromEntries(
          ['<1s', '1-2s', '2-5s', '5-10s', '10s-1m', '1-5m', '5-30m', '30m+'].map((b) => [b, 0]),
        ),
      },
      dictations: { started: 0, failed: 0 },
      updates: { applied: 0, failed: 0 },
      crashes: 0,
      engines: { 'groq whisper': 1 },
    };
    expect(TelemetryBatch.safeParse(ok).success).toBe(true);
    expect(TelemetryBatch.safeParse({ ...ok, deviceName: 'Pixel' }).success).toBe(false);
    expect(
      TelemetryBatch.safeParse({ ...ok, calls: { ...ok.calls, transcript: 'x' } }).success,
    ).toBe(false);
  });

  it('puts a duration in one bucket', () => {
    expect(durationBucket(400)).toBe('<1s');
    expect(durationBucket(1500)).toBe('1-2s');
    expect(durationBucket(90_000)).toBe('1-5m');
    expect(durationBucket(4_000_000)).toBe('30m+');
  });
});
