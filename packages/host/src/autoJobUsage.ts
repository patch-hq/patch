// What the host's own AI jobs have used (spec/02 § Automatic AI jobs): one line
// per run in a log on disk, and the per-job totals reported on
// `host.host.autoJobUsage` for Settings → Usage. Only runs the host made on its
// own are here; a chat's own turns are counted where they always were.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  isAnthropicApiKey,
  type AutoJobBilling,
  type AutoJobUsageId,
  type AutoJobUsageRow,
} from '@patch/wire';
import type { ResultUsage, SdkBackend, SdkRunOptions } from './sdkBackend.js';

export interface AutoJobRun {
  at: number;
  job: AutoJobUsageId;
  billing: AutoJobBilling;
  model?: string;
  ok: boolean;
  /** Tokens the provider reported; characters for paid speech. */
  tokens: number;
  /** Dollars the provider or price table gave; null when none did. */
  usd: number | null;
}

export interface AutoJobLog {
  record(run: AutoJobRun): void;
  rows(now: number): AutoJobUsageRow[];
}

const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

export function createAutoJobLog(path: string, onRecorded?: () => void): AutoJobLog {
  const runs: AutoJobRun[] = [];
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      // Corrupt log: fail loudly at boot rather than report totals that leave runs out.
      runs.push(JSON.parse(line) as AutoJobRun);
    }
  }
  return {
    record(run) {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(run)}\n`);
      runs.push(run);
      onRecorded?.();
    },
    rows(now) {
      const month = monthOf(now);
      const byKey = new Map<string, AutoJobUsageRow>();
      for (const r of runs) {
        const key = `${r.job}:${r.billing}`;
        let row = byKey.get(key);
        if (row === undefined) {
          row = {
            job: r.job,
            billing: r.billing,
            monthRuns: 0,
            allRuns: 0,
            monthFailed: 0,
            allFailed: 0,
            monthTokens: 0,
            allTokens: 0,
            monthUsd: r.billing === 'api' ? 0 : null,
            allUsd: r.billing === 'api' ? 0 : null,
          };
          byKey.set(key, row);
        }
        const inMonth = monthOf(r.at) === month;
        row.allRuns += 1;
        row.allTokens += r.tokens;
        if (!r.ok) row.allFailed += 1;
        if (row.allUsd !== null) row.allUsd += r.usd ?? 0;
        if (inMonth) {
          row.monthRuns += 1;
          row.monthTokens += r.tokens;
          if (!r.ok) row.monthFailed += 1;
          if (row.monthUsd !== null) row.monthUsd += r.usd ?? 0;
        }
      }
      return [...byKey.values()];
    },
  };
}

/** How a run on these credentials is billed: a signed-in account is a subscription, everything else is metered. */
export function billingOf(
  opts: Pick<SdkRunOptions, 'bedrock' | 'modelEndpoint' | 'oauthAccessToken'>,
): AutoJobBilling {
  if (opts.bedrock !== undefined || opts.modelEndpoint !== undefined) return 'api';
  return isAnthropicApiKey(opts.oauthAccessToken) ? 'api' : 'subscription';
}

/**
 * A backend that counts every run as `job`: one log line when the run ends,
 * with the tokens its result reported. A run that throws is logged as failed
 * and still throws.
 */
export function meteredBackend(
  backend: SdkBackend,
  job: AutoJobUsageId,
  log: AutoJobLog,
  now: () => number = Date.now,
): SdkBackend {
  return {
    run(opts) {
      let used: ResultUsage | undefined;
      const inner = backend.run({
        ...opts,
        onResultUsage: (u) => {
          used = u;
          opts.onResultUsage?.(u);
        },
      });
      return (async function* () {
        let ok = false;
        try {
          yield* inner;
          ok = true;
        } finally {
          const billing = billingOf(opts);
          log.record({
            at: now(),
            job,
            billing,
            ...(opts.model !== undefined ? { model: opts.model } : {}),
            ok,
            tokens: used?.tokens ?? 0,
            usd: billing === 'api' ? (used?.costUsd ?? null) : null,
          });
        }
      })();
    },
  };
}
