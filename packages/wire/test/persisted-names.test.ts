import { describe, expect, it } from 'vitest';
import { canonicalizeHostNames, decode } from '../src/index.js';

describe('host rename: data at rest is read under the current names', () => {
  it('canonicalizes daemonVersion and nested daemonId', () => {
    expect(canonicalizeHostNames({ daemonVersion: '1', rows: [{ daemonId: 'a' }] })).toEqual({
      hostVersion: '1',
      rows: [{ hostId: 'a' }],
    });
  });
  // A registry.json persisted before the rename. Missing this one mapping
  // took production down: `RegistryFile` is `.strict()`, so the stale key was
  // rejected AND the required `managerHostId` was absent, and the server
  // crash-looped on boot.
  it('canonicalizes homeDaemonId, the one legacy name that is not a bare daemonId', () => {
    expect(canonicalizeHostNames({ version: 1, homeDaemonId: null })).toEqual({
      version: 1,
      managerHostId: null,
    });
    // Already migrated: the canonical field wins and the stale one is left be.
    expect(canonicalizeHostNames({ homeDaemonId: 'h1', managerHostId: 'h2' })).toEqual({
      homeDaemonId: 'h1',
      managerHostId: 'h2',
    });
  });
  it('does not rewrite a frame arriving over the wire', () => {
    expect(() => decode(JSON.stringify({ type: 'daemon.offline', daemonId: 'h1' }))).toThrow();
    expect(() => decode(JSON.stringify({ type: 'host.offline', daemonId: 'h1' }))).toThrow();
  });
});
