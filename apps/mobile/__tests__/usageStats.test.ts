import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android', Version: 35 } }));
vi.mock('../src/lib/buildInfo', () => ({ mobileBuildInfo: () => ({ version: '0.3.6' }) }));

import { store } from '../src/lib/credential';
import { TelemetryBatch } from '@patch/wire';
import {
  SEND_EVERY_MS,
  countCallCompleted,
  countCallFailed,
  countCallStarted,
  countEngine,
  resetInstallId,
  sendUsageStats,
  setUsageStatsEnabled,
  usageStatsEnabled,
  usageStatsStatus,
} from '../src/lib/usageStats';

const NOW = Date.UTC(2026, 11, 16, 12);

beforeEach(() => {
  store().remove('patch.usageStats.v1');
  process.env['EXPO_PUBLIC_PATCH_TELEMETRY_URL'] = 'https://collector.example';
});

describe('usage stats', () => {
  it('is off by default and counts nothing while off', async () => {
    expect(usageStatsEnabled()).toBe(false);
    countCallStarted();
    const post = vi.fn();
    await sendUsageStats(NOW, post as never);
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses to turn on when the build has no collector', () => {
    delete process.env['EXPO_PUBLIC_PATCH_TELEMETRY_URL'];
    expect(() => setUsageStatsEnabled(true)).toThrow(/no usage stats collector/);
    expect(usageStatsEnabled()).toBe(false);
  });

  it('sends a batch that passes the documented schema, then forgets it', async () => {
    setUsageStatsEnabled(true);
    countCallStarted();
    countCallFailed('microphone');
    countCallCompleted(90_000);
    countEngine('groq whisper');
    const post = vi.fn(async () => ({ status: 204 }) as Response);
    await sendUsageStats(NOW, post as never);
    const [url, init] = post.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe('https://collector.example/v1/batch');
    const batch = TelemetryBatch.parse(JSON.parse(init.body));
    expect(batch).toMatchObject({ platform: 'android', osMajor: 35, appVersion: '0.3.6' });
    expect(batch.calls.started).toBe(1);
    expect(batch.calls.failed.microphone).toBe(1);
    expect(batch.calls.length['1-5m']).toBe(1);
    expect(batch.engines).toEqual({ 'groq whisper': 1 });
    await sendUsageStats(NOW + SEND_EVERY_MS, post as never);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('sends at most once an hour', async () => {
    setUsageStatsEnabled(true);
    countCallStarted();
    const post = vi.fn(async () => ({ status: 204 }) as Response);
    await sendUsageStats(NOW, post as never);
    countCallStarted();
    await sendUsageStats(NOW + SEND_EVERY_MS - 1, post as never);
    expect(post).toHaveBeenCalledTimes(1);
    await sendUsageStats(NOW + SEND_EVERY_MS, post as never);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('keeps a refused batch, says why, and throws', async () => {
    setUsageStatsEnabled(true);
    countCallStarted();
    const post = vi.fn(async () => ({ status: 422 }) as Response);
    await expect(sendUsageStats(NOW, post as never)).rejects.toThrow(/422/);
    expect(usageStatsStatus().lastError).toMatch(/422/);
    const ok = vi.fn(async () => ({ status: 204 }) as Response);
    await sendUsageStats(NOW, ok as never);
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('a new install id drops what was counted under the old one', async () => {
    setUsageStatsEnabled(true);
    const before = usageStatsStatus().installId;
    countCallStarted();
    resetInstallId();
    expect(usageStatsStatus().installId).not.toBe(before);
    const post = vi.fn();
    await sendUsageStats(NOW, post as never);
    expect(post).not.toHaveBeenCalled();
  });
});
