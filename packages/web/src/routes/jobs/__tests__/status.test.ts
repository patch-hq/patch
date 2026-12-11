import { describe, expect, it } from 'vitest';
import { jobDot, runDot } from '../model/status.js';

const on = { enabled: true };

describe('jobDot', () => {
  it('running beats everything', () => {
    expect(jobDot({ enabled: false, inFlight: 1 }, { status: 'chat-error' }).state).toBe('running');
  });
  it('off, archived and finished are hollow, whatever the last run did', () => {
    expect(jobDot({ enabled: false }, { status: 'chat-error' })).toEqual({
      state: 'held',
      tooltip: 'Off',
    });
    expect(jobDot({ ...on, archived: true }, { status: 'ok' }).tooltip).toBe('Archived');
    expect(jobDot({ ...on, expiredAt: 5 }, { status: 'ok' }).tooltip).toBe('Finished');
  });
  it('a job that never ran is hollow', () => {
    expect(jobDot(on, null)).toEqual({ state: 'held', tooltip: 'No runs yet' });
  });
  it.each(['filter-error', 'dispatch-error', 'slot-timeout', 'chat-error', 'gate-error'] as const)(
    '%s is failed',
    (status) => expect(jobDot(on, { status }).state).toBe('failed'),
  );
  it.each(['gate-held', 'queued', 'buffered'] as const)('%s is held', (status) =>
    expect(jobDot(on, { status }).state).toBe('held'),
  );
  it('ok and a filtered-out fire are green, and say which', () => {
    expect(jobDot(on, { status: 'ok' })).toEqual({ state: 'ok', tooltip: 'Last run succeeded' });
    expect(jobDot(on, { status: 'filter-rejected' })).toEqual({
      state: 'ok',
      tooltip: 'Last fire was filtered out',
    });
  });
});

describe('runDot', () => {
  it('names each past fire by outcome', () => {
    expect(runDot('ok')).toEqual({ state: 'ok', tooltip: 'Succeeded' });
    expect(runDot('gate-error').state).toBe('failed');
    expect(runDot('dispatch-error').tooltip).toBe('Failed (dispatch-error)');
    expect(runDot('gate-held').state).toBe('held');
    expect(runDot('filter-rejected').tooltip).toBe('Rejected by its filter');
  });
});
