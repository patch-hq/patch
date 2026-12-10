// A host is named by its own report, else the name the server registered it
// under, and only then by its raw id.

import { describe, it, expect } from 'vitest';
import { hostNameOf } from '../src/stores/presenceStore';

describe('hostNameOf', () => {
  it('prefers the host’s own reported name', () => {
    const p = { host: { hostName: 'Mac' }, registeredName: 'old' } as never;
    expect(hostNameOf(p, 'h_1')).toBe('Mac');
  });

  it('uses the registered name before the host has reported', () => {
    expect(hostNameOf({ host: null, registeredName: 'hetzner' }, 'h_1')).toBe('hetzner');
  });

  it('falls to the id only when nothing names the host', () => {
    expect(hostNameOf({ host: null, registeredName: null }, 'h_1')).toBe('h_1');
    expect(hostNameOf(undefined, 'h_1')).toBe('h_1');
  });
});
