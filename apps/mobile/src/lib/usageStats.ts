// Anonymous usage stats (spec/21 § Telemetry). Off until the person turns the
// switch on in Settings → Privacy; while off nothing is stored, counted or
// sent, and there is no install id. What is counted is exactly `TelemetryBatch` (@patch/wire):
// numbers, duration buckets and engine names, per day, under a random install id.
// A batch goes out when an hour has passed since the last one and anything was
// counted; it is dropped from the phone only once the collector has accepted it.

import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';
import { CALL_FAILURE_STAGES, TelemetryBatch, durationBucket, emptyBuckets } from '@patch/wire';
import type { AppEvent } from './appEvents';
import { mobileBuildInfo } from './buildInfo';
import { store } from './credential';

const KEY = 'patch.usageStats.v1';
export const SEND_EVERY_MS = 60 * 60 * 1000;

type Stage = (typeof CALL_FAILURE_STAGES)[number];
type Counts = Omit<TelemetryBatch, 'installId' | 'appVersion' | 'platform' | 'osMajor'>;

interface State {
  installId: string;
  lastSentAt: number;
  lastError: string | null;
  /** Counted but not yet accepted by the collector, by day. */
  pending: Record<string, Counts>;
}

const collectorUrl = (): string => {
  const url = process.env['EXPO_PUBLIC_PATCH_TELEMETRY_URL'];
  if (!url) throw new Error('no usage stats collector is configured in this build');
  return url;
};

// The stored state is the switch: there is one only while stats are on.
let cached: State | null | undefined;

function read(): State | null {
  if (cached === undefined) {
    const raw = store().getString(KEY);
    cached = raw ? (JSON.parse(raw) as State) : null;
  }
  return cached;
}

function write(state: State | null): void {
  cached = state;
  if (state) store().set(KEY, JSON.stringify(state));
  else store().remove(KEY);
}

/** Test seam: forget the in-memory copy so the next read comes from storage. */
export function __forgetUsageStats(): void {
  cached = undefined;
}

const emptyCounts = (day: string): Counts => ({
  day,
  calls: {
    started: 0,
    completed: 0,
    failed: Object.fromEntries(CALL_FAILURE_STAGES.map((s) => [s, 0])) as Record<Stage, number>,
    timeToFirstReply: emptyBuckets(),
    length: emptyBuckets(),
  },
  dictations: { started: 0, failed: 0 },
  updates: { applied: 0, failed: 0 },
  crashes: 0,
  engines: {},
});

const today = (now: number): string => new Date(now).toISOString().slice(0, 10);

export const usageStatsEnabled = (): boolean => read() !== null;

export const usageStatsStatus = (): {
  lastSentAt: number;
  lastError: string | null;
  installId: string;
} | null => {
  const state = read();
  return (
    state && {
      lastSentAt: state.lastSentAt,
      lastError: state.lastError,
      installId: state.installId,
    }
  );
};

export function setUsageStatsEnabled(on: boolean): void {
  if (!on) return write(null);
  collectorUrl();
  write(read() ?? { installId: randomUUID(), lastSentAt: 0, lastError: null, pending: {} });
}

/** A new random install id, and what was counted under the old one is dropped. */
export function resetInstallId(): void {
  const state = read();
  if (state) write({ ...state, installId: randomUUID(), pending: {} });
}

const tallies: { [T in AppEvent['type']]: (c: Counts, e: Extract<AppEvent, { type: T }>) => void } =
  {
    'call.started': (c, e) => {
      c.calls.started += 1;
      for (const engine of e.engines) c.engines[engine] = (c.engines[engine] ?? 0) + 1;
    },
    'call.failed': (c, e) => void (c.calls.failed[e.stage] += 1),
    'call.completed': (c, e) => {
      c.calls.completed += 1;
      c.calls.length[durationBucket(e.lengthMs)] += 1;
    },
    'voice.problem': () => undefined,
    'dictation.started': (c) => void (c.dictations.started += 1),
    'dictation.failed': (c) => void (c.dictations.failed += 1),
    'update.applied': (c) => void (c.updates.applied += 1),
    'update.failed': (c) => void (c.updates.failed += 1),
    crash: (c) => void (c.crashes += 1),
  };

/** Count an event, if the switch is on. */
export function recordUsage(event: AppEvent, now = Date.now()): void {
  const state = read();
  if (!state) return;
  const day = today(now);
  const counts = state.pending[day] ?? emptyCounts(day);
  (tallies[event.type] as (c: Counts, e: AppEvent) => void)(counts, event);
  write({ ...state, pending: { ...state.pending, [day]: counts } });
}

/**
 * Send what is pending if the switch is on and an hour has passed. A batch the
 * collector refuses stays pending and the refusal is kept for Settings to show.
 */
export async function sendUsageStats(now = Date.now(), post: typeof fetch = fetch): Promise<void> {
  let state = read();
  if (!state || now - state.lastSentAt < SEND_EVERY_MS) return;
  const days = Object.keys(state.pending).sort();
  if (days.length === 0) return;
  const url = collectorUrl();
  for (const day of days) {
    const batch = TelemetryBatch.parse({
      installId: state.installId,
      appVersion: mobileBuildInfo().version,
      platform: 'android',
      osMajor: Number(Platform.Version),
      ...state.pending[day],
    });
    const res = await post(`${url}/v1/batch`, { method: 'POST', body: JSON.stringify(batch) });
    state = read();
    // Switched off, or reset, while the batch was on its way: it is no longer this install's.
    if (!state || state.installId !== batch.installId) return;
    if (res.status !== 204) {
      write({ ...state, lastError: `the collector answered ${res.status}` });
      throw new Error(`usage stats: the collector answered ${res.status}`);
    }
    const { [day]: _sent, ...rest } = state.pending;
    write({ ...state, pending: rest, lastSentAt: now, lastError: null });
  }
}
