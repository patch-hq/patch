// Two sign-ins stating the same device (spec/10 § Surface linking): the newer
// one is kept, an older credential coming back never signs out the newer one,
// and a local credential is not a device at all. Regression: a tool's local
// credential, run inside the desktop app, stated the Mac's id and revoked the
// desktop app's own sign-in.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import { Registry } from '../src/registry.js';

describe('Registry.recordDevice', () => {
  let dir: string;
  let registry: Registry;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-merge-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: generateUserKeypair(() => new Uint8Array(32).fill(7)) });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const surface = (surfaceId: string, issuedAt: number, deviceId?: string) =>
    registry.upsertSurface({
      surfaceId,
      surfaceKind: 'web',
      label: surfaceId,
      issuedAt,
      ...(deviceId !== undefined ? { deviceId } : {}),
    });
  const revoked = (id: string) => registry.isSurfaceRevoked(id);

  it('a newer sign-in connecting revokes the older row for the same device', () => {
    surface('old', 100, 'mac');
    surface('new', 200, 'mac');
    expect(registry.recordDevice('new', 'mac', 'Mac')).toEqual({ merged: ['old'], kept: [] });
    expect(revoked('old')).toBe(true);
    expect(revoked('new')).toBe(false);
  });

  it('a sign-in that only claims the id revokes nothing and does not take it', () => {
    surface('old', 100, 'mac');
    surface('new', 200);
    for (let i = 0; i < 2; i++)
      expect(registry.recordDevice('new', 'mac', 'Mac')).toEqual({ merged: [], kept: ['old'] });
    expect(revoked('old')).toBe(false);
    expect(registry.getSurface('new')?.deviceId).toBeUndefined();
  });

  it('a narrower sign-in never revokes a wider one holding the same id', () => {
    surface('full', 100, 'mac');
    registry.upsertSurface({
      surfaceId: 'calls',
      surfaceKind: 'voice-app',
      label: 'calls',
      issuedAt: 200,
      deviceId: 'mac',
    });
    expect(registry.recordDevice('calls', 'mac', 'Mac')).toEqual({ merged: [], kept: ['full'] });
    expect(revoked('full')).toBe(false);
  });

  it('an older sign-in connecting leaves the newer row signed in', () => {
    surface('new', 200, 'mac');
    surface('old', 100);
    expect(registry.recordDevice('old', 'mac', 'Mac')).toEqual({ merged: [], kept: ['new'] });
    expect(revoked('new')).toBe(false);
    expect(revoked('old')).toBe(false);
  });

  it('a local credential stating a device id revokes nothing and takes no device id', () => {
    surface('desktop', 200, 'mac');
    surface('local-mac-cli', 100);
    expect(registry.recordDevice('local-mac-cli', 'mac', 'Mac')).toEqual({ merged: [], kept: [] });
    expect(revoked('desktop')).toBe(false);
    expect(registry.getSurface('local-mac-cli')?.deviceId).toBeUndefined();
  });

  it('a local credential reissued later still revokes nothing', () => {
    surface('desktop', 100, 'mac');
    surface('local-agent', 300);
    expect(registry.recordDevice('local-agent', 'mac', 'Mac').merged).toEqual([]);
    expect(revoked('desktop')).toBe(false);
  });

  it('a device connecting never revokes a local credential that once stated its id', () => {
    surface('local-mac-cli', 100, 'mac');
    surface('desktop', 200);
    expect(registry.recordDevice('desktop', 'mac', 'Mac')).toEqual({ merged: [], kept: [] });
    expect(revoked('local-mac-cli')).toBe(false);
  });

  it('a sign-in for a device never reuses a local credential that once stated its id', () => {
    surface('local-mac-cli', 100, 'mac');
    registry.recordSurfaceKey('local-mac-cli', 'key');
    expect(registry.surfaceIdForDevice('mac', 'key')).toBeUndefined();
  });

  it('a device listed twice keeps its id when it pairs again, so the older row still merges', () => {
    surface('old', 100, 'mac');
    surface('new', 200, 'mac');
    registry.pairSurface({
      surfaceId: 'new',
      surfaceKind: 'web',
      label: 'Mac',
      issuedAt: 300,
      deviceId: 'mac',
    });
    expect(registry.recordDevice('new', 'mac', 'Mac').merged).toEqual(['old']);
  });

  it('a revoked row is not merged again', () => {
    surface('gone', 50, 'mac');
    registry.revokeSurface('gone');
    surface('new', 200, 'mac');
    expect(registry.recordDevice('new', 'mac', 'Mac').merged).not.toContain('gone');
  });
});
