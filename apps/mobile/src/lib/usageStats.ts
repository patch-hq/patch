// Anonymous usage stats (spec/21 § Telemetry). Off until the person turns the
// switch on in Settings → Privacy; while off nothing is counted and nothing
// leaves the phone. What is counted is exactly `TelemetryBatch` (@patch/wire):
// numbers, duration buckets and engine names, per day, under a random install id.
// A batch goes out when an hour has passed since the last one and anything was
// counted; it is dropped from the phone only once the collector has accepted it.

import { Platform } from 'react-native';
import { CALL_FAILURE_STAGES, TelemetryBatch, durationBucket, emptyBuckets } from '@patch/wire';
import { mobileBuildInfo } from './buildInfo';
import { store } from './credential';

const KEY = 'patch.usageStats.v1';
export const SEND_EVERY_MS = 60 * 60 * 1000;

type Stage = (typeof CALL_FAILURE_STAGES)[number];
type Counts = Omit<TelemetryBatch, 'installId' | 'appVersion' | 'platform' | 'osMajor'>;

interface State {
  enabled: boolean;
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

const newInstallId = (): string => globalThis.crypto.randomUUID();

function read(): State {
  const raw = store().getString(KEY);
  if (!raw)
    return {
      enabled: false,
      installId: newInstallId(),
      lastSentAt: 0,
      lastError: null,
      pending: {},
    };
  return JSON.parse(raw) as State;
}

function write(state: State): void {
  store().set(KEY, JSON.stringify(state));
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

export const usageStatsEnabled = (): boolean => read().enabled;
export const usageStatsStatus = (): {
  lastSentAt: number;
  lastError: string | null;
  installId: string;
} => {
  const { lastSentAt, lastError, installId } = read();
  return { lastSentAt, lastError, installId };
};

export function setUsageStatsEnabled(on: boolean): void {
  if (on) collectorUrl();
  const state = read();
  write({ ...state, enabled: on, pending: on ? state.pending : {} });
}

/** A new random install id, and what was counted under the old one is dropped. */
export function resetInstallId(): void {
  write({ ...read(), installId: newInstallId(), pending: {} });
}

/** Count one event, if the switch is on. */
export function countUsage(change: (c: Counts) => void, now = Date.now()): void {
  const state = read();
  if (!state.enabled) return;
  const day = today(now);
  const counts = state.pending[day] ?? emptyCounts(day);
  change(counts);
  write({ ...state, pending: { ...state.pending, [day]: counts } });
}

export const countCallStarted = (): void => countUsage((c) => void (c.calls.started += 1));
export const countCallFailed = (stage: Stage): void =>
  countUsage((c) => void (c.calls.failed[stage] += 1));
export function countCallCompleted(lengthMs: number): void {
  countUsage((c) => {
    c.calls.completed += 1;
    c.calls.length[durationBucket(lengthMs)] += 1;
  });
}
export const countFirstReply = (ms: number): void =>
  countUsage((c) => void (c.calls.timeToFirstReply[durationBucket(ms)] += 1));
export const countDictation = (outcome: 'started' | 'failed'): void =>
  countUsage((c) => void (c.dictations[outcome] += 1));
export const countUpdate = (outcome: 'applied' | 'failed'): void =>
  countUsage((c) => void (c.updates[outcome] += 1));
export const countCrash = (): void => countUsage((c) => void (c.crashes += 1));
export const countEngine = (name: string): void =>
  countUsage((c) => void (c.engines[name] = (c.engines[name] ?? 0) + 1));

/**
 * Send what is pending if the switch is on and an hour has passed. A batch the
 * collector refuses stays pending and the refusal is kept for Settings to show.
 */
export async function sendUsageStats(now = Date.now(), post: typeof fetch = fetch): Promise<void> {
  let state = read();
  if (!state.enabled || now - state.lastSentAt < SEND_EVERY_MS) return;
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
    if (res.status !== 204) {
      write({ ...read(), lastError: `the collector answered ${res.status}` });
      throw new Error(`usage stats: the collector answered ${res.status}`);
    }
    state = read();
    const { [day]: _sent, ...rest } = state.pending;
    write({ ...state, pending: rest, lastSentAt: now, lastError: null });
  }
}
