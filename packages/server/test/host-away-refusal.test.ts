import { describe, expect, it } from 'vitest';
import { makeRefuseAway } from '../src/host-away-refusal.js';

describe('refuseAway', () => {
  const labels: Record<string, string> = { 'host-1': 'Studio Mac' };
  const kinds: Record<string, 'restarting' | 'offline'> = { 'host-1': 'restarting' };
  const refuse = makeRefuseAway(
    { hostLabel: (id) => labels[id] ?? id },
    { hostAwayKind: (id) => kinds[id] ?? 'offline' },
  );

  it('keeps the host_offline code and names the host by its label', () => {
    expect(refuse('host-1')).toEqual({
      error: 'host_offline',
      message: 'Studio Mac is restarting',
      hostId: 'host-1',
    });
  });

  it('reads offline for a host that is not announced as restarting', () => {
    expect(refuse('host-2').message).toBe('host-2 is offline');
  });
});
