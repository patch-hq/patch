import type { TelemetryBatch } from '@patch/wire';

/** What the collector keeps for one day: sums over every install, never one install's numbers. */
export interface DayTotals {
  day: string;
  batches: number;
  /** Installs that reported, counted once each: ids are hashed with the day and only the count survives it. */
  installs: number;
  byVersion: Record<string, number>;
  byPlatform: Record<string, number>;
  counts: Record<string, number>;
  engines: Record<string, number>;
}

export function emptyDay(day: string): DayTotals {
  return { day, batches: 0, installs: 0, byVersion: {}, byPlatform: {}, counts: {}, engines: {} };
}

const add = (into: Record<string, number>, key: string, n: number): void => {
  into[key] = (into[key] ?? 0) + n;
};

function flatten(batch: TelemetryBatch): Record<string, number> {
  const out: Record<string, number> = {
    'calls.started': batch.calls.started,
    'calls.completed': batch.calls.completed,
    'dictations.started': batch.dictations.started,
    'dictations.failed': batch.dictations.failed,
    'updates.applied': batch.updates.applied,
    'updates.failed': batch.updates.failed,
    crashes: batch.crashes,
  };
  for (const [stage, n] of Object.entries(batch.calls.failed)) out[`calls.failed.${stage}`] = n;
  for (const [b, n] of Object.entries(batch.calls.timeToFirstReply))
    out[`timeToFirstReply.${b}`] = n;
  for (const [b, n] of Object.entries(batch.calls.length)) out[`callLength.${b}`] = n;
  return out;
}

/** Fold one batch into its day. `newInstall` says this is the install's first batch of the day. */
export function addBatch(totals: DayTotals, batch: TelemetryBatch, newInstall: boolean): void {
  totals.batches += 1;
  if (newInstall) totals.installs += 1;
  add(totals.byVersion, batch.appVersion, 1);
  add(totals.byPlatform, `${batch.platform} ${batch.osMajor}`, 1);
  for (const [k, n] of Object.entries(flatten(batch))) add(totals.counts, k, n);
  for (const [engine, n] of Object.entries(batch.engines)) add(totals.engines, engine, n);
}
