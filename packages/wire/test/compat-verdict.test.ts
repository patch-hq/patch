import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  describeCompat,
  hostCompat,
  MIN_SUPPORTED_HOST_VERSION,
  parseVersion,
} from '../src/index.js';

const SERVER = '9.9.9';

describe('hostCompat', () => {
  it('is compatible from the minimum up to the server', () => {
    expect(hostCompat(MIN_SUPPORTED_HOST_VERSION, SERVER)).toEqual({ state: 'compatible' });
    expect(hostCompat(SERVER, SERVER)).toEqual({ state: 'compatible' });
  });

  it('says a host below the minimum must update', () => {
    expect(hostCompat('1.1.3200', '1.1.3350')).toEqual({ state: 'compatible' });
    expect(hostCompat('0.0.1', SERVER)).toEqual({
      state: 'too_old',
      current: '0.0.1',
      required: MIN_SUPPORTED_HOST_VERSION,
      remedy: 'update_host',
    });
  });

  it('says a host ahead of the server means the server must update', () => {
    expect(hostCompat('9.9.10', SERVER)).toEqual({
      state: 'too_new',
      current: SERVER,
      required: '9.9.10',
      remedy: 'update_server',
    });
  });

  it('reads a version nobody can parse as too old, never as compatible', () => {
    expect(hostCompat('dev', SERVER)).toMatchObject({ state: 'too_old', current: 'dev' });
  });

  it('does not call a host ahead when the server version cannot be read', () => {
    expect(hostCompat(MIN_SUPPORTED_HOST_VERSION, 'dev')).toEqual({ state: 'compatible' });
  });
});

describe('describeCompat', () => {
  it('names the host, both versions and what to update', () => {
    expect(describeCompat('Work Mac', hostCompat('0.0.1', SERVER))).toBe(
      `The server has upgraded. Work Mac is on 0.0.1 and needs ${MIN_SUPPORTED_HOST_VERSION} or newer.`,
    );
    expect(describeCompat('Work Mac', hostCompat('9.9.10', SERVER))).toBe(
      'Work Mac is ahead of the server. The server is on 9.9.9 and needs 9.9.10 or newer.',
    );
  });

  it('says nothing when compatible', () => {
    expect(describeCompat('Work Mac', { state: 'compatible' })).toBeUndefined();
  });
});

describe('versions', () => {
  it('parses and compares numerically, null when either side is not a version', () => {
    expect(parseVersion('0.1.317')).toEqual([0, 1, 317]);
    expect(parseVersion('dev')).toBeNull();
    expect(compareVersions('0.1.1000', '0.1.999')).toBeGreaterThan(0);
    expect(compareVersions('0.1.5', '0.1.5')).toBe(0);
    expect(compareVersions('dev', '0.1.5')).toBeNull();
  });
});
