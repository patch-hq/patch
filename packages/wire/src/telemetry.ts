// The anonymous usage stats a person can opt in to send (spec/21 § Telemetry).
// This schema is the whole list of what leaves a device: a field not here is
// never sent, and test/telemetry-schema.test.ts fails the build if one is
// added without being listed there and in the spec.

import { z } from 'zod';

export const CALL_FAILURE_STAGES = ['connect', 'microphone', 'speech', 'reply', 'audio'] as const;
export const DURATION_BUCKETS = [
  '<1s',
  '1-2s',
  '2-5s',
  '5-10s',
  '10s-1m',
  '1-5m',
  '5-30m',
  '30m+',
] as const;

const Count = z.number().int().nonnegative();
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const Buckets = z.object(
  Object.fromEntries(DURATION_BUCKETS.map((b) => [b, Count])) as Record<
    (typeof DURATION_BUCKETS)[number],
    typeof Count
  >,
);

/** What happened on one install since the last batch was acknowledged: counts to add up, never a log. */
export const TelemetryBatch = z
  .object({
    /** Random per install, reset from the Privacy screen, never linked to an account. */
    installId: z.string().uuid(),
    day: Day,
    appVersion: z.string().max(32),
    platform: z.enum(['android', 'ios', 'macos', 'windows', 'linux', 'web']),
    osMajor: Count,
    calls: z
      .object({
        started: Count,
        completed: Count,
        failed: z.object(
          Object.fromEntries(CALL_FAILURE_STAGES.map((s) => [s, Count])) as Record<
            (typeof CALL_FAILURE_STAGES)[number],
            typeof Count
          >,
        ),
        timeToFirstReply: Buckets,
        length: Buckets,
      })
      .strict(),
    dictations: z.object({ started: Count, failed: Count }).strict(),
    updates: z.object({ applied: Count, failed: Count }).strict(),
    crashes: Count,
    /** Speech and voice engine names with how many times each ran, e.g. `groq whisper`. */
    engines: z.record(z.string().max(40), Count),
  })
  .strict();
export type TelemetryBatch = z.infer<typeof TelemetryBatch>;

export function durationBucket(ms: number): (typeof DURATION_BUCKETS)[number] {
  const s = ms / 1000;
  if (s < 1) return '<1s';
  if (s < 2) return '1-2s';
  if (s < 5) return '2-5s';
  if (s < 10) return '5-10s';
  if (s < 60) return '10s-1m';
  if (s < 300) return '1-5m';
  if (s < 1800) return '5-30m';
  return '30m+';
}

export function emptyBuckets(): Record<(typeof DURATION_BUCKETS)[number], number> {
  return Object.fromEntries(DURATION_BUCKETS.map((b) => [b, 0])) as Record<
    (typeof DURATION_BUCKETS)[number],
    number
  >;
}
