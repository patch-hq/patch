import { describe, expect, it } from 'vitest';
import { hostNameOf, type HostPresence } from '../stores/presenceStore.js';

type NameSources = Pick<HostPresence, 'host' | 'registeredName'>;

describe('hostNameOf', () => {
  const reported = { host: { hostName: 'Mac' } as NonNullable<HostPresence['host']> };

  it('prefers what the host reported', () => {
    expect(hostNameOf({ ...reported, registeredName: 'Old' }, 'h1')).toBe('Mac');
  });

  it('keeps the registered name for a host that has not reported since the server restarted', () => {
    const afterRestart: NameSources = { host: null, registeredName: 'Mac' };
    expect(hostNameOf(afterRestart, 'h1')).toBe('Mac');
  });

  it('falls to the id only when nothing names the host', () => {
    expect(hostNameOf({ host: null, registeredName: null }, 'h1')).toBe('h1');
    expect(hostNameOf(undefined, 'h1')).toBe('h1');
  });
});
