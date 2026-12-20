import { api } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { ChatJobTick } from '@patch/wire/jobs';
import { JobTickBar } from '../components/JobTickBar.js';

const job = (over: Partial<ChatJobTick> = {}): ChatJobTick => ({
  jobId: 'j1',
  name: 'Resume Cadence Delivery',
  trigger: 'cron',
  schedule: '*/5 * * * *',
  nextFireAt: 1_000_000 + 134_000,
  periodMs: 300_000,
  ...over,
});

describe('JobTickBar', () => {
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
    }),
  );
  afterEach(() => vi.useRealTimers());

  it('shows the bar and counts down live', async () => {
    const next = Date.now() + 134_000;
    vi.spyOn(api, 'chatJobTicks').mockResolvedValue({ jobs: [job({ nextFireAt: next })] });
    render(<JobTickBar chatId="c1" />);
    await act(async () => {});
    expect(screen.getByTestId('job-tick-name').textContent).toBe('Resume Cadence Delivery');
    expect(screen.getByTestId('job-tick-schedule').textContent).toBe('every 5m');
    expect(screen.getByTestId('job-tick-countdown').textContent).toBe('next 2m 14s');
    await act(async () => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByTestId('job-tick-countdown').textContent).toBe('next 2m 10s');
  });

  it('renders nothing for a chat no job targets', async () => {
    vi.spyOn(api, 'chatJobTicks').mockResolvedValue({ jobs: [] });
    render(<JobTickBar chatId="c2" />);
    await act(async () => {});
    expect(screen.queryByTestId('job-tick-bar')).toBeNull();
  });

  it('says so when the jobs cannot be loaded', async () => {
    vi.spyOn(api, 'chatJobTicks').mockRejectedValue(new Error('boom'));
    render(<JobTickBar chatId="c3" />);
    await act(async () => {});
    expect(screen.getByTestId('job-tick-bar-error').textContent).toContain('boom');
  });
});
